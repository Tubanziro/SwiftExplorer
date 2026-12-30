import { api } from "../../api";
import type {
  ConflictResolution,
  OperationLogEntry,
} from "../../types";
import {
  getTabTitle,
  isPcPath,
  isZipVirtualPath,
  uid,
  ZIP_READ_ONLY_MESSAGE,
} from "../../utils";
import type { ExplorerSlice, ExplorerStore } from "./types";

type TransferSliceKeys =
  | "clipboard"
  | "transferJobs"
  | "conflictPrompt"
  | "setClipboard"
  | "copyOrCutToClipboard"
  | "executeTransfer"
  | "upsertTransferJob"
  | "dismissTransferJob"
  | "resolveConflictPrompt";

export const createTransferSlice: ExplorerSlice<Pick<ExplorerStore, TransferSliceKeys>> = (
  set,
  get
) => {
  let clipboardSeq = 0;

  // Queue concurrent conflict prompts so overlapping transfers never drop or hang a Promise
  const conflictQueue: NonNullable<ExplorerStore["conflictPrompt"]>[] = [];

  const enqueueConflictPrompt = (
    prompt: NonNullable<ExplorerStore["conflictPrompt"]>
  ) => {
    if (!get().conflictPrompt) {
      set({ conflictPrompt: prompt });
    } else {
      conflictQueue.push(prompt);
    }
  };

  return {
  clipboard: null,
  transferJobs: {},
  conflictPrompt: null,

  setClipboard: (clip) => set({ clipboard: clip }),

  copyOrCutToClipboard: async (paths, mode) => {
    if (paths.length === 0) return;
    const seq = ++clipboardSeq;
    const hasZipVirtual = paths.some(isZipVirtualPath);
    let effectivePaths = paths;
    let effectiveMode = mode;

    if (hasZipVirtual) {
      effectiveMode = "copy";
      try {
        const zipParts = paths.filter(isZipVirtualPath);
        const normalParts = paths.filter((p) => !isZipVirtualPath(p));
        const extracted = await api.extractZipItemsToTemp(zipParts);
        effectivePaths = [...normalParts, ...extracted];
      } catch (err) {
        get().pushToast(`ZIP からのコピー準備エラー: ${String(err)}`, "error");
        return;
      }
      // Extracting takes a while: something copied in the meantime is what the user wants now
      if (effectivePaths.length === 0 || seq !== clipboardSeq) return;
    }

    try {
      await api.setClipboardFiles(effectivePaths, effectiveMode === "cut");
    } catch (err) {
      // Pasting prefers the Windows clipboard, which still holds something else
      get().pushToast(`クリップボードを設定できませんでした: ${String(err)}`, "error");
      return;
    }
    if (seq !== clipboardSeq) return;
    set({ clipboard: { mode: effectiveMode, paths: effectivePaths } });
    get().pushToast(
      hasZipVirtual
        ? `ZIP 内から ${effectivePaths.length} 件をコピーしました（外部アプリにも貼り付け可能）`
        : `${effectivePaths.length} 件を${effectiveMode === "copy" ? "コピー" : "切り取り"}しました`,
      "info"
    );
  },

  executeTransfer: async (sources, destDir, isMove) => {
    if (sources.length === 0 || isPcPath(destDir)) return false;

    // A plain path ending in ".zip" is a folder of that name: archives are always addressed by
    // their virtual path
    if (isZipVirtualPath(destDir)) {
      get().pushToast(ZIP_READ_ONLY_MESSAGE, "info");
      return false;
    }

    if (sources.some(isZipVirtualPath)) {
      try {
        const zipSources = sources.filter(isZipVirtualPath);
        const normalSources = sources.filter((p) => !isZipVirtualPath(p));
        const res = await api.extractZipItemsToDir(zipSources, destDir, true);
        if (res.affected.length > 0) {
          get().recordOperation({
            kind: "copy",
            label: `ZIP から ${res.affected.length} 件をコピー → ${getTabTitle(destDir)}`,
            detail: destDir,
            paths: res.affected,
            destDir,
          });
        }
        if (normalSources.length > 0) {
          return await get().executeTransfer(normalSources, destDir, isMove);
        }
        get().pushToast(res.message, "success");
        get().triggerPaneRefresh();
        return true;
      } catch (err) {
        get().pushToast(`ZIP からのコピーエラー: ${String(err)}`, "error");
        return false;
      }
    }

    try {
      const conflicts = await api.checkTransferConflicts(sources, destDir);
      const chosen: ConflictResolution | null =
        conflicts.length === 0
          ? { policy: "rename" }
          : await new Promise((resolve) =>
              enqueueConflictPrompt({ sources, destDir, isMove, conflicts, resolve })
            );
      if (!chosen) return false;

      const jobId = uid("xfer");
      const res = await api.startFileTransfer(
        jobId,
        sources,
        destDir,
        isMove,
        chosen.policy,
        chosen.itemPolicies
      );
      // Also after a failure or cancellation: what was finished until then can be undone
      if (res.affected.length > 0 || res.hadOverwrite) {
        const label =
          `${res.affected.length} 件を${isMove ? "移動" : "コピー"} → ${getTabTitle(destDir)}` +
          (res.ok ? "" : "（中断）");
        if (res.hadOverwrite) {
          const logEntry: OperationLogEntry = {
            id: uid("log"),
            timestampMs: Date.now(),
            action: "exec",
            kind: isMove ? "move" : "copy",
            label: `${label}（上書きあり・戻す不可）`,
            detail: destDir,
          };
          set((st) => ({
            operationLog: [logEntry, ...st.operationLog].slice(0, 120),
          }));
          get().discardRedo();
        } else {
          get().recordOperation({
            kind: isMove ? "move" : "copy",
            label,
            detail: destDir,
            pairs: res.pairs,
            paths: res.affected,
            sources,
            destDir,
          });
        }
      }
      get().pushToast(res.message, res.ok ? "success" : "error");
      get().triggerPaneRefresh();
      void get().refreshDrives();
      return res.ok;
    } catch (err) {
      get().pushToast(String(err), "error");
      get().triggerPaneRefresh();
      void get().refreshDrives();
      return false;
    }
  },

  upsertTransferJob: (ev) => {
    set((s) => ({
      transferJobs: { ...s.transferJobs, [ev.jobId]: ev },
    }));
    if (ev.status !== "running" && ev.status !== "queued" && ev.status !== "paused") {
      setTimeout(() => {
        get().dismissTransferJob(ev.jobId);
      }, 2200);
    }
  },

  dismissTransferJob: (jobId) => {
    set((s) => {
      if (!s.transferJobs[jobId]) return s;
      const next = { ...s.transferJobs };
      delete next[jobId];
      return { transferJobs: next };
    });
  },

  resolveConflictPrompt: (resolution) => {
    const prompt = get().conflictPrompt;
    const next = conflictQueue.shift() ?? null;
    set({ conflictPrompt: next });
    if (prompt) {
      prompt.resolve(resolution);
    }
  },
  };
};
