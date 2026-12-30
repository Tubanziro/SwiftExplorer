import React, { useCallback, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  HardDrive,
  Monitor,
  Star,
} from "lucide-react";
import { api } from "../api";
import type { DriveInfo, QuickAccessItem, SubfolderEntry } from "../types";
import { useExplorerStore } from "../store/explorerStore";
import { formatBytes, normalizePathKey } from "../utils";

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
  const [width, setWidth] = useState(215);
  const [qaOpen, setQaOpen] = useState(true);
  const [pcOpen, setPcOpen] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [childrenCache, setChildrenCache] = useState<
    Record<string, SubfolderEntry[]>
  >({});

  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const showHidden = useExplorerStore((s) => s.showHidden);
  const shellTypes = useExplorerStore((s) => s.shellTypes);
  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const openTab = useExplorerStore((s) => s.openTab);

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

  const toggleExpand = useCallback(
    async (path: string, e: React.MouseEvent) => {
      e.stopPropagation();
      const key = normalizePathKey(path);
      const next = !expanded[key];
      setExpanded((prev) => ({ ...prev, [key]: next }));
      if (next && !childrenCache[key]) {
        try {
          const subs = await api.listSubfolders(path, showHidden);
          setChildrenCache((prev) => ({ ...prev, [key]: subs }));
        } catch {
          setChildrenCache((prev) => ({ ...prev, [key]: [] }));
        }
      }
    },
    [expanded, childrenCache, showHidden]
  );

  const openPath = (path: string, e: React.MouseEvent) => {
    if (e.ctrlKey || e.button === 1) {
      e.preventDefault();
      openTab(activePane.id, path, { activate: true });
    } else {
      navigateTab(activePane.id, path);
    }
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: MouseEvent) => {
      setWidth(Math.max(150, Math.min(380, startW + ev.clientX - startX)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const renderChildren = (parentPath: string, depth: number) => {
    const key = normalizePathKey(parentPath);
    if (!expanded[key]) return null;
    const kids = childrenCache[key];
    if (!kids || kids.length === 0) return null;

    return kids.map((child) => {
      const cKey = normalizePathKey(child.path);
      const isExp = Boolean(expanded[cKey]);
      const isCur = cKey === currentKey;
      return (
        <React.Fragment key={child.path}>
          <div
            className={`nav-tree-row${isCur ? " current" : ""}`}
            style={{ paddingLeft: 8 + depth * 13 }}
            title={child.path}
            onClick={(e) => openPath(child.path, e)}
            onAuxClick={(e) => {
              if (e.button === 1) openPath(child.path, e);
            }}
          >
            <button
              type="button"
              className="nav-chevron-btn"
              onClick={(e) => toggleExpand(child.path, e)}
            >
              {isExp ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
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
          {depth < 5 && renderChildren(child.path, depth + 1)}
        </React.Fragment>
      );
    });
  };

  return (
    <>
      <aside className="nav-pane" style={{ width }}>
        {/* Quick Access */}
        <button
          type="button"
          className="nav-group-header"
          onClick={() => setQaOpen(!qaOpen)}
        >
          {qaOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Star size={14} color="#0067c0" strokeWidth={1.8} />
          <span>クイック アクセス</span>
        </button>

        {qaOpen &&
          quickItems.map((item) => {
            const isCur = normalizePathKey(item.path) === currentKey;
            const icon = pathIcons[item.path] || folderIcon;
            return (
              <div
                key={item.path}
                className={`nav-tree-row${isCur ? " current" : ""}`}
                style={{ paddingLeft: 10 }}
                title={`${item.path}\n（Ctrl+クリック / 中クリックで新しいタブ）`}
                onClick={(e) => openPath(item.path, e)}
                onAuxClick={(e) => {
                  if (e.button === 1) openPath(item.path, e);
                }}
              >
                <span className="nav-chevron-spacer" />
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
            );
          })}

        <div className="nav-separator" />

        {/* PC / Drives with remaining-space capacity bars & expandable tree */}
        <button
          type="button"
          className="nav-group-header"
          onClick={() => setPcOpen(!pcOpen)}
        >
          {pcOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Monitor size={14} color="#0067c0" strokeWidth={1.8} />
          <span>PC</span>
        </button>

        {pcOpen &&
          drives.map((d) => {
            const dKey = normalizePathKey(d.path);
            const isExp = Boolean(expanded[dKey]);
            const isCur = dKey === currentKey;
            const used = d.totalBytes > 0 ? d.totalBytes - d.freeBytes : 0;
            const pct =
              d.totalBytes > 0 ? Math.min(100, (used / d.totalBytes) * 100) : 0;
            const icon = pathIcons[d.path];

            return (
              <div key={d.path} className="nav-drive-block">
                <div
                  className={`nav-tree-row${isCur ? " current" : ""}`}
                  style={{ paddingLeft: 10 }}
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
                    onClick={(e) => toggleExpand(d.path, e)}
                  >
                    {isExp ? (
                      <ChevronDown size={12} />
                    ) : (
                      <ChevronRight size={12} />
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
                {d.totalBytes > 0 && (
                  <div className="nav-drive-bar-wrap">
                    <div className="drive-meter-track">
                      <div
                        className={`drive-meter-fill${pct > 90 ? " danger" : ""}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                )}
                {renderChildren(d.path, 2)}
              </div>
            );
          })}
      </aside>
      <div className="nav-pane-resizer" onMouseDown={startResize} />
    </>
  );
};
