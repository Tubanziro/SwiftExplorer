import { api } from "../../api";
import {
  stepUndoRedo,
  type UndoRedoEvent,
  type UndoRedoState,
} from "../../models/undoRedo";
import type {
  FileOperationRecord,
  OperationLogEntry,
  OpResult,
} from "../../types";
import { normalizePathKey, uid } from "../../utils";
import type { ExplorerSlice, ExplorerStore } from "./types";

type UndoRedoSliceKeys =
  | "undoStack"
  | "redoStack"
  | "operationLog"
  | "undoRedoBusy"
  | "undoRedoPhase"
  | "recordOperation"
  | "undoOperation"
  | "redoOperation"
  | "discardRedo"
  | "clearOperationHistory";

type HistoryFields = Pick<ExplorerStore, "undoRedoPhase" | "undoStack" | "redoStack">;

function toModel(s: HistoryFields): UndoRedoState<FileOperationRecord> {
  return {
    busy: s.undoRedoPhase,
    undoStack: s.undoStack,
    redoStack: s.redoStack,
    maxDepth: 50,
  };
}

function fromModel(m: UndoRedoState<FileOperationRecord>) {
  return {
    undoStack: [...m.undoStack],
    redoStack: [...m.redoStack],
    undoRedoPhase: m.busy,
    undoRedoBusy: m.busy !== "Idle",
  };
}

function makeLogEntry(
  action: OperationLogEntry["action"],
  op: Pick<FileOperationRecord, "kind" | "label" | "detail">
): OperationLogEntry {
  const prefix = { exec: "", undo: "元に戻す: ", redo: "やり直し: " }[action];
  return {
    id: uid("log"),
    timestampMs: Date.now(),
    action,
    kind: op.kind,
    label: `${prefix}${op.label}`,
    detail: op.detail,
  };
}

/** What is left of `op` when only `done` of its items were processed. */
function narrowTo(op: FileOperationRecord, done: string[]): FileOperationRecord {
  if (done.length === 0) return op;
  const keys = new Set(done.map(normalizePathKey));
  return {
    ...op,
    paths: done,
    pairs: op.pairs?.filter(([, to]) => keys.has(normalizePathKey(to))),
  };
}

function reversePairs(op: FileOperationRecord): [string, string][] {
  if (!op.pairs || op.pairs.length === 0) throw new Error("元の場所の情報がありません");
  return [...op.pairs].reverse().map(([from, to]) => [to, from]);
}

function requirePaths(op: FileOperationRecord): string[] {
  if (!op.paths || op.paths.length === 0) throw new Error("対象の項目がありません");
  return op.paths;
}

/** Performs the undo and returns the record as it should be redone. */
async function runUndo(op: FileOperationRecord): Promise<FileOperationRecord> {
  switch (op.kind) {
    case "rename":
    case "move":
      await api.moveExactPairs(reversePairs(op));
      return op;
    case "copy":
    case "create_folder":
    case "create_file": {
      const res = await api.deleteItems(requirePaths(op), false);
      return narrowTo(op, res.affected);
    }
    case "delete_trash": {
      // Items that are no longer in the Recycle Bin stay behind; redo must not touch whatever
      // has taken their place
      const res = await api.restoreFromTrash(requirePaths(op));
      return narrowTo(op, res.affected);
    }
  }
}

/** Performs the redo and returns the record as it should be undone. */
async function runRedo(op: FileOperationRecord): Promise<FileOperationRecord> {
  switch (op.kind) {
    case "rename":
    case "move":
      if (!op.pairs || op.pairs.length === 0) throw new Error("やり直し情報がありません");
      await api.moveExactPairs(op.pairs);
      return op;
    case "copy": {
      // `sources` may include items that were skipped the first time
      const copied = op.pairs?.length ? op.pairs.map(([from]) => from) : op.sources;
      if (!copied || copied.length === 0 || !op.destDir) {
        return narrowTo(op, (await api.restoreFromTrash(requirePaths(op))).affected);
      }
      const res = await api.copyOrMoveItems(copied, op.destDir, false);
      return { ...op, paths: res.affected, pairs: res.pairs };
    }
    case "create_folder":
    case "create_file": {
      let res: OpResult;
      try {
        res = await api.restoreFromTrash(requirePaths(op));
      } catch (err) {
        if (!op.parentDir || !op.itemName) throw err;
        res =
          op.kind === "create_folder"
            ? await api.createFolder(op.parentDir, op.itemName)
            : await api.createFile(op.parentDir, op.itemName);
      }
      return narrowTo(op, res.affected);
    }
    case "delete_trash":
      return narrowTo(op, (await api.deleteItems(requirePaths(op), false)).affected);
  }
}

export const createUndoRedoSlice: ExplorerSlice<Pick<ExplorerStore, UndoRedoSliceKeys>> = (
  set,
  get
) => {
  // The stacks must not change under a running undo / redo, yet a copy started earlier may well
  // finish meanwhile. Its record waits here instead of getting lost.
  const deferred: (() => void)[] = [];
  const whenIdle = (job: () => void) => {
    if (get().undoRedoPhase === "Idle") job();
    else deferred.push(job);
  };

  const dispatch = (
    event: UndoRedoEvent<FileOperationRecord>,
    logEntry?: OperationLogEntry
  ) =>
    set((s) => ({
      ...fromModel(stepUndoRedo(toModel(s), event).state),
      operationLog: logEntry
        ? [logEntry, ...s.operationLog].slice(0, 120)
        : s.operationLog,
    }));

  const run = async (direction: "undo" | "redo") => {
    const isUndo = direction === "undo";
    const { effects } = stepUndoRedo(toModel(get()), {
      type: isUndo ? "StartUndo" : "StartRedo",
    });
    const effect = effects[0];
    if (!effect) return;
    if (effect.type !== "RunUndo" && effect.type !== "RunRedo") {
      get().pushToast(
        isUndo ? "元に戻す操作がありません" : "やり直す操作がありません",
        "info"
      );
      return;
    }

    const op = effect.op;
    dispatch({ type: isUndo ? "StartUndo" : "StartRedo" });
    try {
      const updatedOp = await (isUndo ? runUndo(op) : runRedo(op));
      dispatch({ type: "FinishOk", updatedOp }, makeLogEntry(direction, op));
      const missing = (op.paths?.length ?? 0) - (updatedOp.paths?.length ?? 0);
      const verb = isUndo ? "元に戻しました" : "やり直しました";
      get().pushToast(
        missing > 0
          ? `${verb}（${missing} 件は対象が見つかりませんでした）: ${op.label}`
          : `${verb}: ${op.label}`,
        missing > 0 ? "info" : "success"
      );
    } catch (err) {
      dispatch({ type: "FinishErr" });
      get().pushToast(
        `${isUndo ? "元に戻せませんでした" : "やり直せませんでした"}: ${String(err)}`,
        "error"
      );
    }
    for (const job of deferred.splice(0)) job();
    // Also after an error: part of the work may have been done
    get().triggerPaneRefresh();
    void get().refreshDrives();
  };

  return {
    undoStack: [],
    redoStack: [],
    operationLog: [],
    undoRedoBusy: false,
    undoRedoPhase: "Idle",

    recordOperation: (op) => {
      const rec: FileOperationRecord = {
        ...op,
        id: uid("op"),
        timestampMs: Date.now(),
      };
      whenIdle(() => dispatch({ type: "Record", op: rec }, makeLogEntry("exec", rec)));
    },

    undoOperation: () => run("undo"),
    redoOperation: () => run("redo"),

    discardRedo: () => whenIdle(() => set({ redoStack: [] })),

    clearOperationHistory: () => {
      if (get().undoRedoPhase !== "Idle") return;
      dispatch({ type: "Clear" });
      set({ operationLog: [] });
    },
  };
};
