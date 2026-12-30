import React, { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { DriveInfo, QuickAccessItem } from "./types";
import { useExplorerStore, visiblePaneCount } from "./store/explorerStore";
import { CommandBar } from "./components/CommandBar";
import { HeaderNavBar } from "./components/HeaderNavBar";
import { NavigationSidebar } from "./components/NavigationSidebar";
import { ExplorerPane } from "./components/ExplorerPane";
import { FooterBar } from "./components/FooterBar";
import { MouseGestureOverlay } from "./components/MouseGestureOverlay";
import { SettingsModal } from "./components/SettingsModal";

export const App: React.FC = () => {
  const layout = useExplorerStore((s) => s.layout);
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const favorites = useExplorerStore((s) => s.favorites);
  const showHidden = useExplorerStore((s) => s.showHidden);
  const showFolderSizes = useExplorerStore((s) => s.showFolderSizes);
  const showTreePane = useExplorerStore((s) => s.showTreePane);
  const gesturesEnabled = useExplorerStore((s) => s.gesturesEnabled);
  const gestureThreshold = useExplorerStore((s) => s.gestureThreshold);
  const gestures = useExplorerStore((s) => s.gestures);
  const toasts = useExplorerStore((s) => s.toasts);
  const hydrateSession = useExplorerStore((s) => s.hydrateSession);
  const exportSessionJson = useExplorerStore((s) => s.exportSessionJson);
  const triggerDirRefresh = useExplorerStore((s) => s.triggerDirRefresh);

  const [quickItems, setQuickItems] = useState<QuickAccessItem[]>([]);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [pathIcons, setPathIcons] = useState<Record<string, string>>({});

  const hydratedRef = useRef(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [sessionJson, qa, dr] = await Promise.all([
          api.loadSession().catch(() => null),
          api.getQuickAccess().catch(() => []),
          api.getDrives().catch(() => []),
        ]);
        if (!active) return;
        setQuickItems(qa);
        setDrives(dr);

        const fallback = qa[0]?.path || "C:\\";
        hydrateSession(sessionJson, fallback);
        hydratedRef.current = true;

        const allPaths = [...qa.map((q) => q.path), ...dr.map((d) => d.path)];
        const icons = await api.getPathIcons(allPaths).catch(() => ({}));
        if (active) setPathIcons(icons);
      } catch {
        hydratedRef.current = true;
      }
    })();
    return () => {
      active = false;
    };
  }, [hydrateSession]);

  useEffect(() => {
    if (!hydratedRef.current) return;
    const timer = setTimeout(() => {
      api.saveSession(exportSessionJson()).catch(() => {});
    }, 600);
    return () => clearTimeout(timer);
  }, [
    layout,
    tabGroups,
    activeGroupId,
    favorites,
    showHidden,
    showFolderSizes,
    showTreePane,
    gesturesEnabled,
    gestureThreshold,
    gestures,
    exportSessionJson,
  ]);

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const visibleCount = visiblePaneCount(layout);
  const visiblePanes = activeGroup.panes.slice(0, visibleCount);
  const watchedSignature = visiblePanes
    .map((p) => p.tabs.find((t) => t.id === p.activeTabId)?.path ?? "")
    .join("|");

  useEffect(() => {
    const dirs = Array.from(
      new Set(watchedSignature.split("|").filter(Boolean))
    );
    api.setWatchedDirs(dirs).catch(() => {});
  }, [watchedSignature]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    api
      .onDirChanged((dirPath) => {
        api.invalidateFolderSizes([dirPath]).catch(() => {});
        triggerDirRefresh(dirPath);
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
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

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const targetTag = (e.target as HTMLElement)?.tagName;
      const inInput =
        targetTag === "INPUT" ||
        targetTag === "TEXTAREA" ||
        targetTag === "SELECT";

      const s = useExplorerStore.getState();
      const group = s.getActiveGroup();
      const pane =
        group.panes.find((p) => p.id === group.activePaneId) ?? group.panes[0];
      const activeTab =
        pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0];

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
        } else if (!inInput && e.shiftKey && e.key.toLowerCase() === "t") {
          e.preventDefault();
          s.reopenClosedTab(pane.id);
        } else if (!inInput && e.key.toLowerCase() === "t") {
          e.preventDefault();
          s.openTab(pane.id, activeTab.path, { activate: true });
        } else if (!inInput && e.key.toLowerCase() === "w") {
          e.preventDefault();
          if (activeTab.pinned) {
            s.pushToast("ピン止めタブは保護されています", "info");
          } else {
            s.closeTab(pane.id, activeTab.id);
          }
        } else if (e.key === "Tab") {
          e.preventDefault();
          s.switchTabRelative(pane.id, e.shiftKey ? -1 : 1);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="app-shell">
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
        <main className={`panes-grid layout-${layout}`}>
          {visiblePanes.map((pane) => (
            <ExplorerPane
              key={`${activeGroup.id}-${pane.id}`}
              pane={pane}
              isActive={pane.id === activeGroup.activePaneId}
            />
          ))}
        </main>
      </div>

      <FooterBar />
      <MouseGestureOverlay />
      <SettingsModal />

      {toasts.length > 0 && (
        <div className="toast-container">
          {toasts.map((t) => (
            <div key={t.id} className={`toast ${t.kind}`}>
              {t.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
