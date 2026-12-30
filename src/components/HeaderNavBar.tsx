import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  Filter,
  Folder,
  HardDrive,
  RefreshCw,
  Star,
  X,
} from "lucide-react";
import { useExplorerStore } from "../store/explorerStore";
import type { DriveInfo } from "../types";
import { getParentDir, splitBreadcrumbs } from "../utils";

interface HeaderNavBarProps {
  drives: DriveInfo[];
  pathIcons: Record<string, string>;
}

export const HeaderNavBar: React.FC<HeaderNavBarProps> = ({
  drives,
  pathIcons,
}) => {
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const favorites = useExplorerStore((s) => s.favorites);
  const shellTypes = useExplorerStore((s) => s.shellTypes);

  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const openTab = useExplorerStore((s) => s.openTab);
  const goBack = useExplorerStore((s) => s.goBack);
  const goForward = useExplorerStore((s) => s.goForward);
  const setTabFilter = useExplorerStore((s) => s.setTabFilter);
  const triggerPaneRefresh = useExplorerStore((s) => s.triggerPaneRefresh);
  const removeDuplicateTabsAll = useExplorerStore((s) => s.removeDuplicateTabsAll);
  const dupCount = useExplorerStore((s) => s.countDuplicateTabsAll());

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const activePane =
    activeGroup.panes.find((p) => p.id === activeGroup.activePaneId) ??
    activeGroup.panes[0];
  const activeTab =
    activePane.tabs.find((t) => t.id === activePane.activeTabId) ??
    activePane.tabs[0];

  const [editingAddress, setEditingAddress] = useState(false);
  const [addressDraft, setAddressDraft] = useState(activeTab.path);

  useEffect(() => {
    setAddressDraft(activeTab.path);
    setEditingAddress(false);
  }, [activeTab.path, activeTab.id, activePane.id, activeGroupId]);

  const parentDir = useMemo(() => getParentDir(activeTab.path), [activeTab.path]);
  const breadcrumbs = useMemo(
    () => splitBreadcrumbs(activeTab.path),
    [activeTab.path]
  );
  const folderIcon = shellTypes["__dir__"]?.smallIcon;

  const openQuick = (path: string, e: React.MouseEvent) => {
    if (e.ctrlKey || e.button === 1) {
      e.preventDefault();
      openTab(activePane.id, path, { activate: true });
    } else {
      navigateTab(activePane.id, path);
    }
  };

  return (
    <>
      {/* Row 2: Back / Fwd / Up / Refresh / [x] Close Duplicates + Address Bar + Filter */}
      <div className="header-navbar">
        <button
          type="button"
          className="hdr-icon-btn"
          title="戻る (Alt+← / マウス戻るボタン)"
          disabled={activeTab.historyIndex <= 0}
          onClick={() => goBack(activePane.id)}
        >
          <ArrowLeft size={14} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          className="hdr-icon-btn"
          title="進む (Alt+→ / マウス進むボタン)"
          disabled={activeTab.historyIndex >= activeTab.history.length - 1}
          onClick={() => goForward(activePane.id)}
        >
          <ArrowRight size={14} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          className="hdr-icon-btn"
          title="上のフォルダーへ (Backspace / 余白ダブルクリック)"
          disabled={!parentDir}
          onClick={() => parentDir && navigateTab(activePane.id, parentDir)}
        >
          <ArrowUp size={14} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          className="hdr-icon-btn"
          title="最新の情報に更新 (F5)"
          onClick={() => triggerPaneRefresh(activePane.id)}
        >
          <RefreshCw size={13} strokeWidth={1.7} />
        </button>

        {/* Annotation 4: Close duplicate tabs [X] button */}
        <button
          type="button"
          className={`hdr-icon-btn dup-btn${dupCount > 0 ? " has-dup" : ""}`}
          title={
            dupCount > 0
              ? `重複しているタブを一括で閉じる (${dupCount}件 / ピン止め保護)`
              : "重複しているタブを一括で閉じる"
          }
          onClick={() => removeDuplicateTabsAll()}
        >
          <X size={14} strokeWidth={2} />
          {dupCount > 0 && <span className="hdr-dup-dot">{dupCount}</span>}
        </button>

        {/* Address Bar */}
        <div
          className="address-bar"
          onClick={() => {
            if (!editingAddress) {
              setAddressDraft(activeTab.path);
              setEditingAddress(true);
            }
          }}
        >
          {folderIcon ? (
            <img
              src={folderIcon}
              alt=""
              className="file-icon-img"
              draggable={false}
            />
          ) : (
            <Folder size={14} color="#e5a93c" style={{ flexShrink: 0 }} />
          )}

          {editingAddress ? (
            <input
              autoFocus
              className="address-input"
              value={addressDraft}
              onChange={(e) => setAddressDraft(e.target.value)}
              onBlur={() => setEditingAddress(false)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setEditingAddress(false);
                  navigateTab(activePane.id, addressDraft);
                } else if (e.key === "Escape") {
                  setEditingAddress(false);
                }
              }}
            />
          ) : (
            <div className="breadcrumbs">
              {breadcrumbs.map((c, idx) => (
                <React.Fragment key={c.path}>
                  {idx > 0 && <ChevronRight size={11} className="crumb-sep" />}
                  <button
                    type="button"
                    className="crumb-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigateTab(activePane.id, c.path);
                    }}
                  >
                    {c.label}
                  </button>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>

        {/* Filter Input */}
        <div className="filter-bar-box">
          <input
            id="global-filter-input"
            className="filter-bar-input"
            placeholder="フィルタ"
            value={activeTab.filterQuery}
            onChange={(e) => setTabFilter(activePane.id, e.target.value)}
          />
          {activeTab.filterQuery ? (
            <button
              type="button"
              onClick={() => setTabFilter(activePane.id, "")}
              style={{ display: "inline-flex", color: "#666" }}
            >
              <X size={12} />
            </button>
          ) : (
            <Filter size={12} color="#777777" style={{ flexShrink: 0 }} />
          )}
        </div>
      </div>

      {/* Row 3: Thin Drive & Favorites Strip */}
      <div className="quick-strip">
        {drives.map((d) => (
          <button
            key={d.path}
            type="button"
            className="quick-strip-btn"
            title={`${d.label} (${d.letter})\nCtrl+クリック / 中クリックで新しいタブ`}
            onClick={(e) => openQuick(d.path, e)}
            onAuxClick={(e) => {
              if (e.button === 1) openQuick(d.path, e);
            }}
          >
            {pathIcons[d.path] ? (
              <img
                src={pathIcons[d.path]}
                alt=""
                width={14}
                height={14}
                draggable={false}
              />
            ) : (
              <HardDrive size={12} />
            )}
            <span>
              {d.label} ({d.letter})
            </span>
          </button>
        ))}

        {favorites.length > 0 && <div className="quick-strip-sep" />}

        {favorites.map((fav) => (
          <button
            key={fav.id}
            type="button"
            className="quick-strip-btn"
            title={fav.path}
            onClick={(e) => openQuick(fav.path, e)}
            onAuxClick={(e) => {
              if (e.button === 1) openQuick(fav.path, e);
            }}
          >
            <Star size={11} color="#d97706" />
            <span>{fav.name}</span>
          </button>
        ))}
      </div>
    </>
  );
};
