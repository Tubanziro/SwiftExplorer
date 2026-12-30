import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  RefreshCw,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useExplorerStore } from "../store/explorerStore";
import type { FavoriteItem } from "../types";
import {
  getParentDir,
  getTabTitle,
  normalizePathKey,
  splitBreadcrumbs,
} from "../utils";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";

export const HeaderNavBar: React.FC = () => {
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
  const addFavorite = useExplorerStore((s) => s.addFavorite);
  const renameFavorite = useExplorerStore((s) => s.renameFavorite);
  const removeFavorite = useExplorerStore((s) => s.removeFavorite);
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

  const [bmCtx, setBmCtx] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);
  const [renamingBmId, setRenamingBmId] = useState<string | null>(null);
  const [bmDraft, setBmDraft] = useState("");
  const [bmDropHover, setBmDropHover] = useState(false);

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

  const currentBookmark = useMemo(() => {
    const key = normalizePathKey(activeTab.path);
    return favorites.find((f) => normalizePathKey(f.path) === key) ?? null;
  }, [favorites, activeTab.path]);

  const toggleCurrentBookmark = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (currentBookmark) {
      removeFavorite(currentBookmark.id);
    } else {
      addFavorite(activeTab.title, activeTab.path);
    }
  };

  const openBookmark = (path: string, e: React.MouseEvent) => {
    if (e.ctrlKey || e.button === 1) {
      e.preventDefault();
      openTab(activePane.id, path, { activate: true });
    } else {
      navigateTab(activePane.id, path);
    }
  };

  const openItemContextMenu = (e: React.MouseEvent, fav: FavoriteItem) => {
    e.preventDefault();
    e.stopPropagation();
    setBmCtx({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: "開く",
          icon: <FolderOpen size={14} />,
          onClick: () => navigateTab(activePane.id, fav.path),
        },
        {
          label: "新しいタブで開く",
          icon: <FolderPlus size={14} />,
          onClick: () => openTab(activePane.id, fav.path, { activate: true }),
        },
        { type: "separator" },
        {
          label: "名前の変更",
          icon: <Pencil size={14} />,
          onClick: () => {
            setRenamingBmId(fav.id);
            setBmDraft(fav.name);
          },
        },
        {
          label: "削除",
          icon: <Trash2 size={14} />,
          danger: true,
          onClick: () => removeFavorite(fav.id),
        },
      ],
    });
  };

  const commitBookmarkRename = () => {
    if (renamingBmId && bmDraft.trim()) {
      renameFavorite(renamingBmId, bmDraft.trim());
    }
    setRenamingBmId(null);
  };

  const handleBookmarkDrop = (e: React.DragEvent) => {
    const raw = e.dataTransfer.getData("application/x-swiftexplorer-files");
    if (!raw) return;
    e.preventDefault();
    setBmDropHover(false);
    try {
      const { paths } = JSON.parse(raw) as { paths: string[] };
      for (const p of paths) {
        addFavorite(getTabTitle(p), p);
      }
    } catch {
      // ignore
    }
  };

  return (
    <>
      {/* Row 2: Navigation + [x] Close Duplicates + Address Bar (with Bookmark Star) + Filter */}
      <div className="explorer-navbar">
        <button
          type="button"
          className="nav-ghost-btn"
          title="戻る (Alt+← / マウス戻るボタン)"
          disabled={activeTab.historyIndex <= 0}
          onClick={() => goBack(activePane.id)}
        >
          <ArrowLeft size={16} strokeWidth={1.65} />
        </button>
        <button
          type="button"
          className="nav-ghost-btn"
          title="進む (Alt+→ / マウス進むボタン)"
          disabled={activeTab.historyIndex >= activeTab.history.length - 1}
          onClick={() => goForward(activePane.id)}
        >
          <ArrowRight size={16} strokeWidth={1.65} />
        </button>
        <button
          type="button"
          className="nav-ghost-btn"
          title="上のフォルダーへ (Backspace / 余白ダブルクリック)"
          disabled={!parentDir}
          onClick={() => parentDir && navigateTab(activePane.id, parentDir)}
        >
          <ArrowUp size={16} strokeWidth={1.65} />
        </button>
        <button
          type="button"
          className="nav-ghost-btn"
          title="最新の情報に更新 (F5)"
          onClick={() => triggerPaneRefresh(activePane.id)}
        >
          <RefreshCw size={14} strokeWidth={1.7} />
        </button>

        {/* Close Duplicate Tabs [X] button */}
        <button
          type="button"
          className={`nav-ghost-btn dup-btn${dupCount > 0 ? " has-dup" : ""}`}
          title={
            dupCount > 0
              ? `重複しているタブを一括で閉じる (${dupCount}件 / ピン止め保護)`
              : "重複しているタブを一括で閉じる"
          }
          onClick={() => removeDuplicateTabsAll()}
        >
          <X size={15} strokeWidth={2} />
          {dupCount > 0 && <span className="dup-badge-dot">{dupCount}</span>}
        </button>

        {/* Address Bar with browser-style Bookmark Star on the far right */}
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
            <Folder size={15} color="#e5a93c" style={{ flexShrink: 0 }} />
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
                  {idx > 0 && <ChevronRight size={12} className="crumb-sep" />}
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

          <button
            type="button"
            className={`address-star-btn${currentBookmark ? " bookmarked" : ""}`}
            title={
              currentBookmark
                ? "このフォルダーをブックマークから削除"
                : "このフォルダーをブックマークに追加"
            }
            onClick={toggleCurrentBookmark}
          >
            <Star
              size={14}
              strokeWidth={1.7}
              fill={currentBookmark ? "currentColor" : "none"}
            />
          </button>
        </div>

        {/* Filter / Search Box */}
        <div className="search-box">
          <input
            id="global-filter-input"
            className="search-input"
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
              <X size={13} />
            </button>
          ) : (
            <Search size={13} color="#767676" style={{ flexShrink: 0 }} />
          )}
        </div>
      </div>

      {/* Row 3: Bookmark Bar — only shown when at least 1 bookmark exists (no bar right-click) */}
      {favorites.length > 0 && (
        <div
          className={`bookmark-bar${bmDropHover ? " drop-hover" : ""}`}
          onDragOver={(e) => {
            if (
              e.dataTransfer.types.includes("application/x-swiftexplorer-files")
            ) {
              e.preventDefault();
              setBmDropHover(true);
            }
          }}
          onDragLeave={() => setBmDropHover(false)}
          onDrop={handleBookmarkDrop}
        >
          {favorites.map((fav) => {
            const isRenaming = renamingBmId === fav.id;
            return (
              <div
                key={fav.id}
                className="bookmark-item"
                title={`${fav.path}\n（クリックで移動 / 中クリックで新規タブ / 右クリックで削除）`}
                onClick={(e) => !isRenaming && openBookmark(fav.path, e)}
                onAuxClick={(e) => {
                  if (e.button === 1 && !isRenaming) openBookmark(fav.path, e);
                }}
                onContextMenu={(e) => openItemContextMenu(e, fav)}
              >
                {folderIcon ? (
                  <img
                    src={folderIcon}
                    alt=""
                    width={14}
                    height={14}
                    draggable={false}
                  />
                ) : (
                  <Folder size={13} color="#e5a93c" />
                )}
                {isRenaming ? (
                  <input
                    autoFocus
                    className="bookmark-rename-input"
                    value={bmDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setBmDraft(e.target.value)}
                    onBlur={commitBookmarkRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitBookmarkRename();
                      else if (e.key === "Escape") setRenamingBmId(null);
                    }}
                  />
                ) : (
                  <span>{fav.name}</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {bmCtx && (
        <ContextMenu
          x={bmCtx.x}
          y={bmCtx.y}
          items={bmCtx.items}
          onClose={() => setBmCtx(null)}
        />
      )}
    </>
  );
};
