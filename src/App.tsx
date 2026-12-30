import React, { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AlertCircle, CheckCircle2, Info } from "lucide-react";
import { api } from "./api";
import type { DriveInfo, QuickAccessItem } from "./types";
import { isAnyModalOpen, useExplorerStore, visiblePaneCount } from "./store/explorerStore";
import {
  getTabTitle,
  getVolumeRoot,
  isPcPath,
  isZipVirtualPath,
  matchesShortcutCombo,
  matchShortcutWithReverse,
  planDrop,
  toNavigablePaths,
} from "./utils";
import { createSessionSaver } from "./utils/sessionSaver";
import { useWindowDrag } from "./utils/useWindowDrag";
import { CommandBar } from "./components/CommandBar";
import { HeaderNavBar } from "./components/HeaderNavBar";
import { NavigationSidebar } from "./components/NavigationSidebar";
import { ExplorerPane } from "./components/ExplorerPane";
import { DetailsPanel } from "./components/DetailsPanel";
import { FooterBar } from "./components/FooterBar";
import { MouseGestureOverlay } from "./components/MouseGestureOverlay";
import { SettingsModal } from "./components/SettingsModal";
import { CommandPalette } from "./components/CommandPalette";
import { QuickPreviewModal } from "./components/QuickPreviewModal";
import { BatchRenameModal } from "./components/BatchRenameModal";
import { ConflictModal } from "./components/ConflictModal";
import { ZipViewerModal } from "./components/ZipViewerModal";
import { TransferProgressOverlay } from "./components/TransferProgressOverlay";
import { DragGhostOverlay } from "./components/DragGhostOverlay";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The file may be locked for a moment, e.g. by a virus scanner. */
async function loadSessionWithRetry(): Promise<string | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await api.loadSession();
    } catch (err) {
      if (attempt >= 4) throw err;
      await sleep(250 * attempt);
    }
  }
}

const ToastContainer: React.FC = () => {
  const toasts = useExplorerStore((s) => s.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="toast-container" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.kind === "success" ? (
            <CheckCircle2 size={14} color="var(--success)" />
          ) : t.kind === "error" ? (
            <AlertCircle size={14} color="var(--danger)" />
          ) : (
            <Info size={14} color="var(--accent)" />
          )}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
};

const ModalHost: React.FC<{
  quickItems: QuickAccessItem[];
  drives: DriveInfo[];
}> = ({ quickItems, drives }) => {
  const settingsOpen = useExplorerStore((s) => s.settingsOpen);
  const commandPaletteOpen = useExplorerStore((s) => s.commandPaletteOpen);
  const hasQuickPreview = useExplorerStore((s) => s.quickPreview !== null);
  const hasBatchRename = useExplorerStore(
    (s) => Boolean(s.batchRenameEntries && s.batchRenameEntries.length > 0)
  );
  const hasConflict = useExplorerStore((s) => s.conflictPrompt !== null);
  const hasZipViewer = useExplorerStore((s) => s.zipViewerPath !== null);

  return (
    <>
      {settingsOpen && <SettingsModal />}
      {commandPaletteOpen && (
        <CommandPalette quickItems={quickItems} drives={drives} />
      )}
      {hasQuickPreview && <QuickPreviewModal />}
      {hasBatchRename && <BatchRenameModal />}
      {hasConflict && <ConflictModal />}
      {hasZipViewer && <ZipViewerModal />}
    </>
  );
};

export const App: React.FC = () => {
  const layout = useExplorerStore((s) => s.layout);
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const showTreePane = useExplorerStore((s) => s.showTreePane);
  const showDetailsPane = useExplorerStore((s) => s.showDetailsPane);
  const themeMode = useExplorerStore((s) => s.themeMode);
  const resolvedTheme = useExplorerStore((s) => s.resolvedTheme);
  const splitRatioH = useExplorerStore((s) => s.splitRatioH);
  const splitRatioV = useExplorerStore((s) => s.splitRatioV);
  const drives = useExplorerStore((s) => s.drives);

  const hydrateSession = useExplorerStore((s) => s.hydrateSession);
  const triggerDirRefresh = useExplorerStore((s) => s.triggerDirRefresh);
  const setResolvedTheme = useExplorerStore((s) => s.setResolvedTheme);
  const setSplitRatioH = useExplorerStore((s) => s.setSplitRatioH);
  const setSplitRatioV = useExplorerStore((s) => s.setSplitRatioV);
  const setDownloadsPath = useExplorerStore((s) => s.setDownloadsPath);
  const setDrivesStore = useExplorerStore((s) => s.setDrives);
  const setLargePathIcons = useExplorerStore((s) => s.setLargePathIcons);
  const upsertTransferJob = useExplorerStore((s) => s.upsertTransferJob);

  const [quickItems, setQuickItems] = useState<QuickAccessItem[]>([]);
  const [pathIcons, setPathIcons] = useState<Record<string, string>>({});
  const [draggingSplit, setDraggingSplit] = useState<"h" | "v" | null>(null);

  const hydratedRef = useRef(false);
  const panesStageRef = useRef<HTMLElement>(null);
  const beginWindowDrag = useWindowDrag();

  // Sync theme attribute on document element (and live-track Windows system theme changes)
  useEffect(() => {
    let active = true;
    const apply = (t: "light" | "dark") => {
      if (!active) return;
      setResolvedTheme(t);
      document.documentElement.setAttribute("data-theme", t);
    };

    const resolve = async () => {
      if (themeMode === "light" || themeMode === "dark") {
        apply(themeMode);
        return;
      }
      const sys = await api.getSystemTheme().catch(() => {
        return window.matchMedia?.("(prefers-color-scheme: dark)").matches
          ? ("dark" as const)
          : ("light" as const);
      });
      apply(sys);
    };
    void resolve();

    if (themeMode !== "system") {
      return () => {
        active = false;
      };
    }

    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onMqChange = () => {
      void resolve();
    };
    const onFocus = () => {
      void resolve();
    };
    mq?.addEventListener?.("change", onMqChange);
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      mq?.removeEventListener?.("change", onMqChange);
      window.removeEventListener("focus", onFocus);
    };
  }, [themeMode, setResolvedTheme]);

  // Initial load of session, quick access, drives, icons
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [session, qa, dr] = await Promise.all([
          loadSessionWithRetry().then(
            (json) => ({ json, error: null }),
            (error: unknown) => ({ json: null, error })
          ),
          api.getQuickAccess().catch(() => []),
          api.getDrives().catch(() => []),
        ]);
        if (!active) return;
        setQuickItems(qa);
        setDrivesStore(dr);
        const dlItem = qa.find((q) => q.kind === "downloads");
        setDownloadsPath(dlItem?.path ?? null);

        const fallback = qa[0]?.path || "C:\\";
        hydrateSession(session.json, fallback);
        if (session.error === null) {
          hydratedRef.current = true;
        } else {
          // Stay "not hydrated": saving now would replace the unreadable session with an empty one
          useExplorerStore
            .getState()
            .pushToast(
              `前回のセッションを読み込めませんでした。上書きを防ぐため、今回の変更は保存されません（${String(
                session.error
              )}）`,
              "error"
            );
        }

        const allPaths = [...qa.map((q) => q.path), ...dr.map((d) => d.path)];
        const drivePaths = dr.map((d) => d.path);
        const [icons, largeIcons] = await Promise.all([
          api.getPathIcons(allPaths).catch(() => ({})),
          api.getLargePathIcons(drivePaths).catch(() => ({})),
        ]);
        if (active) {
          setPathIcons(icons);
          setLargePathIcons(largeIcons);
        }
      } catch (err) {
        useExplorerStore.getState().pushToast(`起動時の読み込みエラー: ${String(err)}`, "error");
      }
    })();
    return () => {
      active = false;
    };
  }, [hydrateSession, setDownloadsPath, setDrivesStore, setLargePathIcons]);

  // Hot-plug USB / external drive updates
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api
      .onDrivesChanged(async (nextDrives) => {
        if (disposed) return;
        setDrivesStore(nextDrives);
        const drivePaths = nextDrives.map((d) => d.path);
        const [smallIcons, largeIcons] = await Promise.all([
          api.getPathIcons(drivePaths).catch(() => ({})),
          api.getLargePathIcons(drivePaths).catch(() => ({})),
        ]);
        if (!disposed) {
          setPathIcons((prev) => ({ ...prev, ...smallIcons }));
          setLargePathIcons(largeIcons);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [setDrivesStore, setLargePathIcons]);

  // Streaming file transfer progress events
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api
      .onTransferProgress((ev) => {
        if (!disposed) upsertTransferJob(ev);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [upsertTransferJob]);

  // Native External File Drag & Drop (from Explorer, Desktop, Browser -> SwiftExplorer)
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let lastHovered: HTMLElement | null = null;

    const clearHover = () => {
      if (lastHovered) {
        lastHovered.classList.remove("ptr-drop-hover");
        lastHovered = null;
      }
    };

    const resolveTarget = (physX: number, physY: number): HTMLElement | null => {
      const dpr = window.devicePixelRatio || 1;
      const cx = physX / dpr;
      const cy = physY / dpr;
      const els = document.elementsFromPoint(cx, cy) as HTMLElement[];
      for (const el of els) {
        if (
          el.dataset.dropBookmark === "1" ||
          el.dataset.dropTabstripPaneId ||
          el.dataset.dropDir ||
          el.dataset.dropPaneDir
        ) {
          return el;
        }
      }
      return null;
    };

    const handleDrop = async (paths: string[], target: HTMLElement | null) => {
      const s = useExplorerStore.getState();
      // Read before waiting: the target may be reused for something else afterwards
      const { dropBookmark, dropTabstripPaneId, dropDir, dropPaneDir } = target?.dataset ?? {};
      let destDir = dropDir || dropPaneDir;
      if (!destDir) {
        const g = s.getActiveGroup();
        const pane = g.panes.find((p) => p.id === g.activePaneId) ?? g.panes[0];
        destDir = (pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0])?.path;
      }

      // The page gets no key events while another program owns the drag, so ask Windows
      const info = await api.inspectDrop(paths).catch(() => null);
      if (disposed) return;

      if (dropBookmark === "1" || dropTabstripPaneId) {
        const places = toNavigablePaths(paths, info?.dirs ?? []);
        if (places.length === 0) {
          s.pushToast("ここにはフォルダーか ZIP をドロップしてください", "info");
        }
        for (const p of places) {
          if (dropTabstripPaneId) s.openTab(dropTabstripPaneId, p, { activate: true });
          else s.addFavorite(getTabTitle(p), p);
        }
        return;
      }

      if (!destDir || isPcPath(destDir)) return;
      const destVol = getVolumeRoot(destDir);
      const allSameVol =
        Boolean(destVol) &&
        !isZipVirtualPath(destDir) &&
        paths.every((p) => getVolumeRoot(p) === destVol);
      // Windows Explorer standard: same volume -> Move, different volume -> Copy (Ctrl forces
      // Copy, Shift forces Move). Copy if the keys are unknown
      const isMove = info !== null && !info.ctrl && (info.shift || allSameVol);
      const plan = planDrop(paths, destDir, isMove);
      if (plan.blocked) {
        s.pushToast("フォルダーをそれ自身の中へは移動・コピーできません", "error");
      } else if (plan.items.length > 0) {
        void s.executeTransfer(plan.items, destDir, isMove);
      }
    };

    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed) return;
        // Ignore self-drops while an outbound native drag from SwiftExplorer is in progress
        // and drops onto panes covered by a dialog
        const state = useExplorerStore.getState();
        if (state.nativeDragActive || isAnyModalOpen(state)) {
          clearHover();
          return;
        }
        const payload = event.payload;
        if (payload.type === "over" || payload.type === "enter") {
          const target = resolveTarget(payload.position.x, payload.position.y);
          if (lastHovered !== target) {
            clearHover();
            if (target) {
              target.classList.add("ptr-drop-hover");
              lastHovered = target;
            }
          }
        } else if (payload.type === "leave") {
          clearHover();
        } else if (payload.type === "drop") {
          clearHover();
          if (payload.paths.length === 0) return;
          const target = resolveTarget(payload.position.x, payload.position.y);
          void handleDrop(payload.paths, target);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      clearHover();
      unlisten?.();
    };
  }, []);

  // Auto-save session via direct Zustand subscription (zero React re-renders on col/sidebar/toast changes)
  useEffect(() => {
    const saver = createSessionSaver(
      () => api.saveSession(useExplorerStore.getState().exportSessionJson()),
      600
    );
    const unsub = useExplorerStore.subscribe((state, prev) => {
      if (!hydratedRef.current) return;
      const persistedChanged =
        state.layout !== prev.layout ||
        state.tabGroups !== prev.tabGroups ||
        state.activeGroupId !== prev.activeGroupId ||
        state.favorites !== prev.favorites ||
        state.recentPaths !== prev.recentPaths ||
        state.closedTabs !== prev.closedTabs ||
        state.showHidden !== prev.showHidden ||
        state.showFolderSizes !== prev.showFolderSizes ||
        state.showSizeBars !== prev.showSizeBars ||
        state.showShellOverlays !== prev.showShellOverlays ||
        state.showTreePane !== prev.showTreePane ||
        state.syncTreeWithPath !== prev.syncTreeWithPath ||
        state.showDetailsPane !== prev.showDetailsPane ||
        state.themeMode !== prev.themeMode ||
        state.listDensity !== prev.listDensity ||
        state.splitRatioH !== prev.splitRatioH ||
        state.splitRatioV !== prev.splitRatioV ||
        state.colWidths !== prev.colWidths ||
        state.sidebarWidth !== prev.sidebarWidth ||
        state.gesturesEnabled !== prev.gesturesEnabled ||
        state.gestureThreshold !== prev.gestureThreshold ||
        state.gestures !== prev.gestures ||
        state.customShortcuts !== prev.customShortcuts;
      if (persistedChanged) saver.schedule();
    });

    // Without this, whatever changed in the last moment before closing would be lost
    let disposed = false;
    let unlisten: (() => void) | null = null;
    getCurrentWindow()
      .onCloseRequested(async () => {
        await Promise.race([saver.flush(), sleep(1500)]);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") void saver.flush();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      disposed = true;
      unlisten?.();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unsub();
      void saver.flush();
    };
  }, []);

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const visibleCount = visiblePaneCount(layout);
  const visiblePanes = activeGroup.panes.slice(0, visibleCount);
  const watchedSignature = visiblePanes
    .map((p) => p.tabs.find((t) => t.id === p.activeTabId)?.path ?? "")
    .join("|");

  useEffect(() => {
    const dirs = Array.from(
      new Set(
        watchedSignature
          .split("|")
          .filter((p) => Boolean(p) && !isPcPath(p) && !isZipVirtualPath(p))
      )
    );
    api.setWatchedDirs(dirs).catch(() => {});
  }, [watchedSignature]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api
      .onDirChanged((dirPath) => {
        if (disposed) return;
        api.invalidateFolderSizes([dirPath]).catch(() => {});
        api.invalidateOverlays([dirPath]).catch(() => {});
        triggerDirRefresh(dirPath);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [triggerDirRefresh]);

  // Mouse Back / Forward side buttons (XButton1 = 3, XButton2 = 4)
  useEffect(() => {
    const handleSideButtonDown = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      e.stopPropagation();
    };

    const handleSideButtonUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      e.stopPropagation();
      const s = useExplorerStore.getState();
      const paneEl = (e.target as HTMLElement | null)?.closest("[data-pane-id]");
      const targetPaneId =
        paneEl?.getAttribute("data-pane-id") ?? s.getActiveGroup().activePaneId;
      if (e.button === 3) {
        s.goBack(targetPaneId);
      } else {
        s.goForward(targetPaneId);
      }
    };

    window.addEventListener("mousedown", handleSideButtonDown, true);
    window.addEventListener("mouseup", handleSideButtonUp, true);
    window.addEventListener("auxclick", handleSideButtonDown, true);
    return () => {
      window.removeEventListener("mousedown", handleSideButtonDown, true);
      window.removeEventListener("mouseup", handleSideButtonUp, true);
      window.removeEventListener("auxclick", handleSideButtonDown, true);
    };
  }, []);

  // Global keyboard shortcuts (with IME guard & customizable bindings)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const targetTag = (e.target as HTMLElement)?.tagName;
      const inInput =
        targetTag === "INPUT" ||
        targetTag === "TEXTAREA" ||
        targetTag === "SELECT";

      const s = useExplorerStore.getState();
      if (isAnyModalOpen({ ...s, commandPaletteOpen: false })) return;

      const group = s.getActiveGroup();
      const pane =
        group.panes.find((p) => p.id === group.activePaneId) ?? group.panes[0];
      const activeTab =
        pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0];

      if (matchesShortcutCombo(e, s.getShortcut("commandPalette"))) {
        e.preventDefault();
        s.setCommandPaletteOpen(!s.commandPaletteOpen, "all");
        return;
      }

      if (matchesShortcutCombo(e, s.getShortcut("operationHistory"))) {
        e.preventDefault();
        if (s.commandPaletteOpen && s.commandPaletteTab === "history") {
          s.setCommandPaletteOpen(false);
        } else {
          s.setCommandPaletteOpen(true, "history");
        }
        return;
      }

      // The palette has the focus in its search box; with nothing typed there, Ctrl+Z / Ctrl+Y
      // act on the operation history it shows
      const paletteHistoryIdle =
        s.commandPaletteOpen &&
        s.commandPaletteTab === "history" &&
        (!inInput || (e.target as HTMLInputElement).value === "");
      if (s.commandPaletteOpen && !paletteHistoryIdle) return;
      const canUndo = !inInput || paletteHistoryIdle;

      if (canUndo && e.ctrlKey && !e.altKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          void s.redoOperation();
        } else {
          void s.undoOperation();
        }
        return;
      }
      if (canUndo && e.ctrlKey && !e.altKey && e.key.toLowerCase() === "y") {
        e.preventDefault();
        void s.redoOperation();
        return;
      }
      if (s.commandPaletteOpen) return;

      if (
        matchesShortcutCombo(e, s.getShortcut("focusAddress")) ||
        (e.altKey && !e.ctrlKey && e.key.toLowerCase() === "d")
      ) {
        e.preventDefault();
        s.requestAddressFocus();
        return;
      }

      if (matchesShortcutCombo(e, s.getShortcut("toggleDetails"))) {
        e.preventDefault();
        s.toggleDetailsPane();
        return;
      }

      const paneStep = inInput
        ? null
        : matchShortcutWithReverse(e, s.getShortcut("focusNextPane"));
      if (paneStep) {
        e.preventDefault();
        s.cycleActivePane(paneStep === "reverse" ? -1 : 1);
        return;
      }

      if (!inInput && e.altKey && !e.ctrlKey && ["1", "2", "3", "4"].includes(e.key)) {
        e.preventDefault();
        s.focusPaneByIndex(Number(e.key) - 1);
        return;
      }

      if (!inInput && matchesShortcutCombo(e, s.getShortcut("reopenTab"))) {
        e.preventDefault();
        s.reopenClosedTab(pane.id);
        return;
      }
      if (!inInput && matchesShortcutCombo(e, s.getShortcut("newFolder"))) {
        e.preventDefault();
        s.dispatchPaneCommand("newFolder", pane.id);
        return;
      }
      if (!inInput && matchesShortcutCombo(e, s.getShortcut("newTab"))) {
        e.preventDefault();
        s.openTab(pane.id, activeTab.path, { activate: true });
        return;
      }
      if (!inInput && matchesShortcutCombo(e, s.getShortcut("closeTab"))) {
        e.preventDefault();
        if (activeTab.pinned) {
          s.pushToast("ロック中のタブは保護されています", "info");
        } else {
          s.closeTab(pane.id, activeTab.id);
        }
        return;
      }

      if (e.ctrlKey && !e.altKey) {
        if (e.key === "1") {
          e.preventDefault();
          s.setLayout("1");
        } else if (e.key === "2") {
          e.preventDefault();
          s.setLayout("2h");
        } else if (e.key === "3") {
          e.preventDefault();
          s.setLayout("2v");
        } else if (e.key === "4") {
          e.preventDefault();
          s.setLayout("4");
        } else if (e.key === "Tab") {
          e.preventDefault();
          s.switchTabRelative(pane.id, e.shiftKey ? -1 : 1);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const startSplitDrag = (axis: "h" | "v") => (e: React.MouseEvent) => {
    e.preventDefault();
    const stage = panesStageRef.current;
    if (!stage) return;
    setDraggingSplit(axis);
    const rect = stage.getBoundingClientRect();
    beginWindowDrag(
      (ev) => {
        if (axis === "h") setSplitRatioH((ev.clientX - rect.left) / Math.max(1, rect.width));
        else setSplitRatioV((ev.clientY - rect.top) / Math.max(1, rect.height));
      },
      () => setDraggingSplit(null)
    );
  };

  const renderPane = (idx: number) => {
    const pane = activeGroup.panes[idx];
    if (!pane) return null;
    return (
      <ExplorerPane
        key={`${activeGroup.id}-${pane.id}`}
        pane={pane}
        isActive={pane.id === activeGroup.activePaneId}
      />
    );
  };

  const leftPct = `${(splitRatioH * 100).toFixed(2)}%`;
  const topPct = `${(splitRatioV * 100).toFixed(2)}%`;

  return (
    <div className="app-shell" data-theme={resolvedTheme}>
      <CommandBar />
      <HeaderNavBar />

      <div className="workspace">
        {showTreePane && (
          <NavigationSidebar
            quickItems={quickItems}
            drives={drives}
            pathIcons={pathIcons}
          />
        )}

        <main ref={panesStageRef} className="panes-stage">
          {layout === "1" && (
            <div className="pane-slot" style={{ flex: 1 }}>
              {renderPane(0)}
            </div>
          )}

          {layout === "2h" && (
            <div className="panes-row" style={{ flex: 1 }}>
              <div className="pane-slot" style={{ flexBasis: leftPct, flexShrink: 0 }}>
                {renderPane(0)}
              </div>
              <div
                className={`pane-splitter-v${draggingSplit === "h" ? " dragging" : ""}`}
                title="ドラッグで幅を調整（ダブルクリックで 50:50 にリセット）"
                onMouseDown={startSplitDrag("h")}
                onDoubleClick={() => setSplitRatioH(0.5)}
              />
              <div className="pane-slot" style={{ flex: 1 }}>
                {renderPane(1)}
              </div>
            </div>
          )}

          {layout === "2v" && (
            <>
              <div className="pane-slot" style={{ flexBasis: topPct, flexShrink: 0 }}>
                {renderPane(0)}
              </div>
              <div
                className={`pane-splitter-h${draggingSplit === "v" ? " dragging" : ""}`}
                title="ドラッグで高さを調整（ダブルクリックで 50:50 にリセット）"
                onMouseDown={startSplitDrag("v")}
                onDoubleClick={() => setSplitRatioV(0.5)}
              />
              <div className="pane-slot" style={{ flex: 1 }}>
                {renderPane(1)}
              </div>
            </>
          )}

          {layout === "4" && (
            <>
              <div className="panes-row" style={{ flexBasis: topPct, flexShrink: 0 }}>
                <div className="pane-slot" style={{ flexBasis: leftPct, flexShrink: 0 }}>
                  {renderPane(0)}
                </div>
                <div
                  className={`pane-splitter-v${draggingSplit === "h" ? " dragging" : ""}`}
                  title="ドラッグで幅を調整（ダブルクリックで 50:50 にリセット）"
                  onMouseDown={startSplitDrag("h")}
                  onDoubleClick={() => setSplitRatioH(0.5)}
                />
                <div className="pane-slot" style={{ flex: 1 }}>
                  {renderPane(1)}
                </div>
              </div>
              <div
                className={`pane-splitter-h${draggingSplit === "v" ? " dragging" : ""}`}
                title="ドラッグで高さを調整（ダブルクリックで 50:50 にリセット）"
                onMouseDown={startSplitDrag("v")}
                onDoubleClick={() => setSplitRatioV(0.5)}
              />
              <div className="panes-row" style={{ flex: 1 }}>
                <div className="pane-slot" style={{ flexBasis: leftPct, flexShrink: 0 }}>
                  {renderPane(2)}
                </div>
                <div
                  className={`pane-splitter-v${draggingSplit === "h" ? " dragging" : ""}`}
                  title="ドラッグで幅を調整（ダブルクリックで 50:50 にリセット）"
                  onMouseDown={startSplitDrag("h")}
                  onDoubleClick={() => setSplitRatioH(0.5)}
                />
                <div className="pane-slot" style={{ flex: 1 }}>
                  {renderPane(3)}
                </div>
              </div>
            </>
          )}
        </main>

        {showDetailsPane && <DetailsPanel />}
      </div>

      <FooterBar />
      <MouseGestureOverlay />
      <DragGhostOverlay />
      <TransferProgressOverlay />
      <ModalHost quickItems={quickItems} drives={drives} />
      <ToastContainer />
    </div>
  );
};
