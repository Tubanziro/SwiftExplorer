import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  HardDrive,
  Monitor,
} from "lucide-react";
import { api } from "../api";
import type { DriveInfo, QuickAccessItem, SubfolderEntry, TabState } from "../types";
import { useExplorerStore } from "../store/explorerStore";
import {
  formatBytes,
  isPcPath,
  isZipVirtualPath,
  normalizePathKey,
  PC_PATH,
  splitBreadcrumbs,
} from "../utils";
import { useWindowDrag } from "../utils/useWindowDrag";

/** The longest time Windows lets pass between the clicks of a double click by default. */
const DOUBLE_CLICK_MS = 500;

interface NavigationSidebarProps {
  quickItems: QuickAccessItem[];
  drives: DriveInfo[];
  pathIcons: Record<string, string>;
}

export const NavigationSidebar: React.FC<NavigationSidebarProps> = ({
  quickItems,
  drives,
  pathIcons,
}) => {
  const width = useExplorerStore((s) => s.sidebarWidth);
  const setSidebarWidth = useExplorerStore((s) => s.setSidebarWidth);
  const sidebarRefreshSeq = useExplorerStore((s) => s.sidebarRefreshSeq);
  const lastSidebarChangedDir = useExplorerStore((s) => s.lastSidebarChangedDir);
  const syncTreeWithPath = useExplorerStore((s) => s.syncTreeWithPath);

  const beginWindowDrag = useWindowDrag();
  const navPaneRef = useRef<HTMLElement>(null);

  const [resizing, setResizing] = useState(false);
  const [pcExpanded, setPcExpanded] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [expandedPaths, setExpandedPaths] = useState<Record<string, string>>({});
  const [childrenCache, setChildrenCache] = useState<
    Record<string, SubfolderEntry[]>
  >({});
  const [loadingKeys, setLoadingKeys] = useState<Record<string, boolean>>({});

  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const showHidden = useExplorerStore((s) => s.showHidden);
  const shellTypes = useExplorerStore((s) => s.shellTypes);
  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const openTab = useExplorerStore((s) => s.openTab);
  const moveNavigationToNewTab = useExplorerStore((s) => s.moveNavigationToNewTab);

  /** The last click that navigated, and the tab as it was before. */
  const lastClickRef = useRef<{
    paneId: string;
    before: TabState;
    path: string;
    at: number;
  } | null>(null);

  const expandedPathsRef = useRef(expandedPaths);
  expandedPathsRef.current = expandedPaths;

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const activePane =
    activeGroup.panes.find((p) => p.id === activeGroup.activePaneId) ??
    activeGroup.panes[0];
  const activeTab =
    activePane.tabs.find((t) => t.id === activePane.activeTabId) ??
    activePane.tabs[0];

  const currentKey = normalizePathKey(activeTab.path);
  const folderIcon = shellTypes["__dir__"]?.smallIcon;

  const childrenCacheRef = useRef(childrenCache);
  childrenCacheRef.current = childrenCache;
  const loadSeqRef = useRef<Record<string, number>>({});

  // Loads run side by side; for each folder only the most recent one counts
  const loadChildren = useCallback(async (paths: string[], includeHidden: boolean) => {
    const results = await Promise.all(
      paths.map(async (path) => {
        const key = normalizePathKey(path);
        const seq = (loadSeqRef.current[key] ?? 0) + 1;
        loadSeqRef.current[key] = seq;
        const subs = await api.listSubfolders(path, includeHidden).catch(() => null);
        return { key, seq, subs };
      })
    );
    setChildrenCache((prev) => {
      const next = { ...prev };
      for (const { key, seq, subs } of results) {
        if (loadSeqRef.current[key] !== seq) continue;
        if (subs) next[key] = subs;
        // Not "empty": expanding again gets another try, e.g. once a share is back
        else delete next[key];
      }
      return next;
    });
  }, []);

  // Refresh expanded tree nodes differentially when directories change (or all on showHidden/manual refresh)
  const prevShowHiddenRef = useRef(showHidden);
  useEffect(() => {
    const showHiddenChanged = prevShowHiddenRef.current !== showHidden;
    prevShowHiddenRef.current = showHidden;

    const expandedNow = expandedPathsRef.current;
    const changedKey =
      !showHiddenChanged && lastSidebarChangedDir
        ? normalizePathKey(lastSidebarChangedDir)
        : null;
    const isInside = (key: string, ancestor: string) =>
      key === ancestor || key.startsWith(ancestor.endsWith("\\") ? ancestor : `${ancestor}\\`);

    // Collapsed folders are not reloaded: forget them, so that expanding does it
    setChildrenCache((prev) => {
      const stale = Object.keys(prev).filter(
        (k) => !(k in expandedNow) && (changedKey === null || isInside(k, changedKey))
      );
      if (stale.length === 0) return prev;
      const next = { ...prev };
      for (const k of stale) {
        delete next[k];
        loadSeqRef.current[k] = (loadSeqRef.current[k] ?? 0) + 1;
      }
      return next;
    });

    const targets = Object.entries(expandedNow)
      .filter(
        ([k]) => changedKey === null || isInside(changedKey, k) || isInside(k, changedKey)
      )
      .map(([, path]) => path);
    if (targets.length > 0) void loadChildren(targets, showHidden);
  }, [showHidden, sidebarRefreshSeq, lastSidebarChangedDir, loadChildren]);

  // Auto-expand navigation tree to match the active folder when syncTreeWithPath is enabled
  useEffect(() => {
    if (!syncTreeWithPath) return;
    if (isPcPath(activeTab.path) || isZipVirtualPath(activeTab.path)) return;
    // Expand every ancestor (from drive root down to parent of current folder)
    const ancestors = splitBreadcrumbs(activeTab.path).slice(0, -1);
    if (ancestors.length === 0) return;

    let cancelled = false;
    const reveal = () => {
      setPcExpanded(true);
      setExpanded((prev) => {
        const next = { ...prev };
        for (const c of ancestors) next[normalizePathKey(c.path)] = true;
        return next;
      });
      setExpandedPaths((prev) => {
        const next = { ...prev };
        for (const c of ancestors) next[normalizePathKey(c.path)] = c.path;
        return next;
      });

      const missing = ancestors
        .map((c) => c.path)
        .filter((p) => !childrenCacheRef.current[normalizePathKey(p)]);
      void loadChildren(missing, showHidden).then(() => {
        requestAnimationFrame(() => {
          if (cancelled) return;
          navPaneRef.current
            ?.querySelector<HTMLElement>(".nav-tree-row.current")
            ?.scrollIntoView({ block: "nearest" });
        });
      });
    };

    // After a click in the tree itself, the row must stay under the mouse for a second click
    const click = lastClickRef.current;
    const wait =
      click && normalizePathKey(click.path) === normalizePathKey(activeTab.path)
        ? click.at + DOUBLE_CLICK_MS - performance.now()
        : 0;
    const timer = wait > 0 ? setTimeout(reveal, wait) : null;
    if (timer === null) reveal();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [syncTreeWithPath, activeTab.path, showHidden, loadChildren]);

  const toggleExpand = useCallback(
    async (path: string, e: React.MouseEvent) => {
      e.stopPropagation();
      const key = normalizePathKey(path);
      const next = !expanded[key];
      setExpanded((prev) => ({ ...prev, [key]: next }));
      setExpandedPaths((prev) => {
        const copy = { ...prev };
        if (next) copy[key] = path;
        else delete copy[key];
        return copy;
      });
      if (next && !childrenCache[key]) {
        setLoadingKeys((prev) => ({ ...prev, [key]: true }));
        await loadChildren([path], showHidden);
        setLoadingKeys((prev) => ({ ...prev, [key]: false }));
      }
    },
    [expanded, childrenCache, showHidden, loadChildren]
  );

  const openPath = (path: string, e: React.MouseEvent) => {
    if (e.ctrlKey || e.button === 1) {
      e.preventDefault();
      openTab(activePane.id, path, { activate: true });
      return;
    }
    // The first click navigates without waiting for a possible second one, which then moves the
    // folder to a new tab
    const last = lastClickRef.current;
    if (e.detail >= 2 && last?.path === path) {
      if (e.detail === 2) moveNavigationToNewTab(last.paneId, last.before, path);
      return;
    }
    lastClickRef.current = {
      paneId: activePane.id,
      before: activeTab,
      path,
      at: performance.now(),
    };
    navigateTab(activePane.id, path);
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setResizing(true);
    const startX = e.clientX;
    const startW = width;
    beginWindowDrag(
      (ev) => setSidebarWidth(startW + ev.clientX - startX),
      () => setResizing(false)
    );
  };

  const renderChildren = (parentPath: string, depth: number) => {
    const key = normalizePathKey(parentPath);
    if (!expanded[key]) return null;
    const kids = childrenCache[key];
    if (loadingKeys[key] && !kids) {
      return (
        <div
          style={{
            paddingLeft: 26 + depth * 14,
            fontSize: 11,
            color: "var(--text-muted)",
            height: 22,
            display: "flex",
            alignItems: "center",
          }}
        >
          読み込み中...
        </div>
      );
    }
    if (!kids || kids.length === 0) return null;

    return kids.map((child) => {
      const cKey = normalizePathKey(child.path);
      const isExp = Boolean(expanded[cKey]);
      const isCur = cKey === currentKey;
      const loadedEmpty =
        Array.isArray(childrenCache[cKey]) && childrenCache[cKey].length === 0;

      return (
        <React.Fragment key={child.path}>
          <div
            role="treeitem"
            aria-expanded={loadedEmpty ? undefined : isExp}
            aria-selected={isCur}
            data-drop-dir={child.path}
            className={`nav-tree-row${isCur ? " current" : ""}`}
            style={{ paddingLeft: 6 + depth * 14 }}
            title={child.path}
            onClick={(e) => openPath(child.path, e)}
            onAuxClick={(e) => {
              if (e.button === 1) openPath(child.path, e);
            }}
          >
            {loadedEmpty ? (
              <span className="nav-chevron-spacer" />
            ) : (
              <button
                type="button"
                className="nav-chevron-btn"
                aria-label={isExp ? `${child.name} を折りたたむ` : `${child.name} を展開`}
                onClick={(e) => toggleExpand(child.path, e)}
              >
                {isExp ? (
                  <ChevronDown size={14} strokeWidth={2} />
                ) : (
                  <ChevronRight size={14} strokeWidth={2} />
                )}
              </button>
            )}
            {folderIcon ? (
              <img
                src={folderIcon}
                alt=""
                className="nav-icon-img"
                draggable={false}
              />
            ) : (
              <Folder size={14} color="#e5a93c" style={{ flexShrink: 0 }} />
            )}
            <span className="nav-label">{child.name}</span>
          </div>
          {depth < 7 && renderChildren(child.path, depth + 1)}
        </React.Fragment>
      );
    });
  };

  const isPcSelected = currentKey === normalizePathKey(PC_PATH);

  return (
    <>
      <aside
        ref={navPaneRef}
        className="nav-pane"
        role="tree"
        aria-label="ナビゲーションツリー"
        style={{ width }}
      >
        {quickItems.map((item) => {
          const key = normalizePathKey(item.path);
          const isExp = Boolean(expanded[key]);
          const isCur = key === currentKey;
          const icon = pathIcons[item.path] || folderIcon;
          const loadedEmpty =
            Array.isArray(childrenCache[key]) && childrenCache[key].length === 0;

          return (
            <React.Fragment key={item.path}>
              <div
                role="treeitem"
                aria-expanded={loadedEmpty ? undefined : isExp}
                aria-selected={isCur}
                data-drop-dir={item.path}
                className={`nav-tree-row${isCur ? " current" : ""}`}
                style={{ paddingLeft: 6 }}
                title={`${item.path}\n（ダブルクリック / Ctrl+クリック / 中クリックで新しいタブ）`}
                onClick={(e) => openPath(item.path, e)}
                onAuxClick={(e) => {
                  if (e.button === 1) openPath(item.path, e);
                }}
              >
                {loadedEmpty ? (
                  <span className="nav-chevron-spacer" />
                ) : (
                  <button
                    type="button"
                    className="nav-chevron-btn"
                    aria-label={isExp ? `${item.name} を折りたたむ` : `${item.name} を展開`}
                    onClick={(e) => toggleExpand(item.path, e)}
                  >
                    {isExp ? (
                      <ChevronDown size={14} strokeWidth={2} />
                    ) : (
                      <ChevronRight size={14} strokeWidth={2} />
                    )}
                  </button>
                )}
                {icon ? (
                  <img
                    src={icon}
                    alt=""
                    className="nav-icon-img"
                    draggable={false}
                  />
                ) : (
                  <Folder size={14} color="#e5a93c" />
                )}
                <span className="nav-label">{item.name}</span>
              </div>
              {renderChildren(item.path, 1)}
            </React.Fragment>
          );
        })}

        <div className="nav-separator" />

        <div
          role="treeitem"
          aria-expanded={pcExpanded}
          aria-selected={isPcSelected}
          className={`nav-tree-row${isPcSelected ? " current" : ""}`}
          style={{ paddingLeft: 6 }}
          title="PC（デバイスとドライブを表示）"
          onClick={(e) => openPath(PC_PATH, e)}
          onAuxClick={(e) => {
            if (e.button === 1) openPath(PC_PATH, e);
          }}
        >
          <button
            type="button"
            className="nav-chevron-btn"
            aria-label={pcExpanded ? "PC を折りたたむ" : "PC を展開"}
            onClick={(e) => {
              e.stopPropagation();
              setPcExpanded((v) => !v);
            }}
          >
            {pcExpanded ? (
              <ChevronDown size={14} strokeWidth={2} />
            ) : (
              <ChevronRight size={14} strokeWidth={2} />
            )}
          </button>
          <Monitor
            size={15}
            color="var(--accent)"
            strokeWidth={1.75}
            style={{ flexShrink: 0 }}
          />
          <span className="nav-label">PC</span>
        </div>

        {pcExpanded &&
          drives.map((d) => {
            const dKey = normalizePathKey(d.path);
            const isExp = Boolean(expanded[dKey]);
            const isCur = dKey === currentKey;
            const icon = pathIcons[d.path];

            return (
              <React.Fragment key={d.path}>
                <div
                  role="treeitem"
                  aria-expanded={isExp}
                  aria-selected={isCur}
                  data-drop-dir={d.path}
                  className={`nav-tree-row${isCur ? " current" : ""}`}
                  style={{ paddingLeft: 20 }}
                  title={`${d.label} (${d.letter})\n空き領域: ${formatBytes(
                    d.freeBytes
                  )} / ${formatBytes(d.totalBytes)}`}
                  onClick={(e) => openPath(d.path, e)}
                  onAuxClick={(e) => {
                    if (e.button === 1) openPath(d.path, e);
                  }}
                >
                  <button
                    type="button"
                    className="nav-chevron-btn"
                    aria-label={
                      isExp ? `${d.label} を折りたたむ` : `${d.label} を展開`
                    }
                    onClick={(e) => toggleExpand(d.path, e)}
                  >
                    {isExp ? (
                      <ChevronDown size={14} strokeWidth={2} />
                    ) : (
                      <ChevronRight size={14} strokeWidth={2} />
                    )}
                  </button>
                  {icon ? (
                    <img
                      src={icon}
                      alt=""
                      className="nav-icon-img"
                      draggable={false}
                    />
                  ) : (
                    <HardDrive size={14} style={{ flexShrink: 0 }} />
                  )}
                  <span className="nav-label">
                    {d.label} ({d.letter})
                  </span>
                </div>
                {renderChildren(d.path, 2)}
              </React.Fragment>
            );
          })}
      </aside>
      <div
        className={`nav-pane-resizer${resizing ? " dragging" : ""}`}
        onMouseDown={startResize}
      />
    </>
  );
};
