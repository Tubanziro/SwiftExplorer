import React, { useCallback, useState } from "react";
import { ChevronDown, ChevronRight, Folder, HardDrive, Monitor } from "lucide-react";
import { api } from "../api";
import type { DriveInfo, QuickAccessItem, SubfolderEntry } from "../types";
import { useExplorerStore } from "../store/explorerStore";
import { normalizePathKey } from "../utils";

interface PaneTreeProps {
  paneId: string;
  currentPath: string;
  quickItems: QuickAccessItem[];
  drives: DriveInfo[];
  pathIcons: Record<string, string>;
}

export const PaneTree: React.FC<PaneTreeProps> = ({
  paneId,
  currentPath,
  quickItems,
  drives,
  pathIcons,
}) => {
  const [width, setWidth] = useState(175);
  const [pcOpen, setPcOpen] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [childrenCache, setChildrenCache] = useState<
    Record<string, SubfolderEntry[]>
  >({});

  const showHidden = useExplorerStore((s) => s.showHidden);
  const shellTypes = useExplorerStore((s) => s.shellTypes);
  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const openTab = useExplorerStore((s) => s.openTab);

  const currentKey = normalizePathKey(currentPath);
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
      openTab(paneId, path, { activate: true });
    } else {
      navigateTab(paneId, path);
    }
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: MouseEvent) => {
      setWidth(Math.max(110, Math.min(340, startW + ev.clientX - startX)));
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
            className={`tree-row${isCur ? " current" : ""}`}
            style={{ paddingLeft: 4 + depth * 12 }}
            title={child.path}
            onClick={(e) => openPath(child.path, e)}
            onAuxClick={(e) => {
              if (e.button === 1) openPath(child.path, e);
            }}
          >
            <button
              type="button"
              className="tree-chevron"
              onClick={(e) => toggleExpand(child.path, e)}
            >
              {isExp ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            </button>
            {folderIcon ? (
              <img
                src={folderIcon}
                alt=""
                className="tree-icon"
                draggable={false}
              />
            ) : (
              <Folder size={14} color="#e5a93c" style={{ flexShrink: 0 }} />
            )}
            <span className="tree-label">{child.name}</span>
          </div>
          {depth < 5 && renderChildren(child.path, depth + 1)}
        </React.Fragment>
      );
    });
  };

  return (
    <>
      <div className="pane-tree" style={{ width }}>
        {quickItems.map((item) => {
          const k = normalizePathKey(item.path);
          const isCur = k === currentKey;
          const isExp = Boolean(expanded[k]);
          const icon = pathIcons[item.path] || folderIcon;
          return (
            <React.Fragment key={item.path}>
              <div
                className={`tree-row${isCur ? " current" : ""}`}
                style={{ paddingLeft: 4 }}
                title={item.path}
                onClick={(e) => openPath(item.path, e)}
                onAuxClick={(e) => {
                  if (e.button === 1) openPath(item.path, e);
                }}
              >
                <button
                  type="button"
                  className="tree-chevron"
                  onClick={(e) => toggleExpand(item.path, e)}
                >
                  {isExp ? (
                    <ChevronDown size={11} />
                  ) : (
                    <ChevronRight size={11} />
                  )}
                </button>
                {icon ? (
                  <img
                    src={icon}
                    alt=""
                    className="tree-icon"
                    draggable={false}
                  />
                ) : (
                  <Folder size={14} color="#e5a93c" />
                )}
                <span className="tree-label">{item.name}</span>
              </div>
              {renderChildren(item.path, 1)}
            </React.Fragment>
          );
        })}

        <div
          className="tree-row"
          style={{ paddingLeft: 4, marginTop: 2 }}
          onClick={() => setPcOpen(!pcOpen)}
        >
          <span className="tree-chevron">
            {pcOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          </span>
          <Monitor size={14} color="#0067c0" style={{ flexShrink: 0 }} />
          <span className="tree-label">PC</span>
        </div>

        {pcOpen &&
          drives.map((d) => {
            const dKey = normalizePathKey(d.path);
            const isExp = Boolean(expanded[dKey]);
            const isCur = dKey === currentKey;
            const icon = pathIcons[d.path];
            return (
              <React.Fragment key={d.path}>
                <div
                  className={`tree-row${isCur ? " current" : ""}`}
                  style={{ paddingLeft: 16 }}
                  title={`${d.label} (${d.letter})`}
                  onClick={(e) => openPath(d.path, e)}
                  onAuxClick={(e) => {
                    if (e.button === 1) openPath(d.path, e);
                  }}
                >
                  <button
                    type="button"
                    className="tree-chevron"
                    onClick={(e) => toggleExpand(d.path, e)}
                  >
                    {isExp ? (
                      <ChevronDown size={11} />
                    ) : (
                      <ChevronRight size={11} />
                    )}
                  </button>
                  {icon ? (
                    <img
                      src={icon}
                      alt=""
                      className="tree-icon"
                      draggable={false}
                    />
                  ) : (
                    <HardDrive size={14} style={{ flexShrink: 0 }} />
                  )}
                  <span className="tree-label">
                    {d.label} ({d.letter})
                  </span>
                </div>
                {renderChildren(d.path, 2)}
              </React.Fragment>
            );
          })}
      </div>
      <div className="pane-tree-resizer" onMouseDown={startResize} />
    </>
  );
};
