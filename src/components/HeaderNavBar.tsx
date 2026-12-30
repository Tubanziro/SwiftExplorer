import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  HardDrive,
  History,
  Monitor,
  Pencil,
  RefreshCw,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import { useExplorerStore } from "../store/explorerStore";
import type { FavoriteItem, SubfolderEntry } from "../types";
import {
  getParentDir,
  getTabTitle,
  isPcPath,
  isZipVirtualPath,
  normalizePathKey,
  PC_PATH,
  splitBreadcrumbs,
} from "../utils";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";

/** Enter, Escape and the arrow keys belong to the IME while it is composing. */
const isComposingKey = (e: React.KeyboardEvent) =>
  e.nativeEvent.isComposing || e.keyCode === 229;

export const HeaderNavBar: React.FC = () => {
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const favorites = useExplorerStore((s) => s.favorites);
  const shellTypes = useExplorerStore((s) => s.shellTypes);
  const drives = useExplorerStore((s) => s.drives);
  const showHidden = useExplorerStore((s) => s.showHidden);
  const addressFocusSeq = useExplorerStore((s) => s.addressFocusSeq);

  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const openTab = useExplorerStore((s) => s.openTab);
  const goBack = useExplorerStore((s) => s.goBack);
  const goForward = useExplorerStore((s) => s.goForward);
  const jumpHistory = useExplorerStore((s) => s.jumpHistory);
  const setTabFilter = useExplorerStore((s) => s.setTabFilter);
  const setTabRecursiveSearch = useExplorerStore((s) => s.setTabRecursiveSearch);
  const triggerPaneRefresh = useExplorerStore((s) => s.triggerPaneRefresh);
  const refreshDrives = useExplorerStore((s) => s.refreshDrives);
  const removeDuplicateTabsAll = useExplorerStore((s) => s.removeDuplicateTabsAll);
  const addFavorite = useExplorerStore((s) => s.addFavorite);
  const renameFavorite = useExplorerStore((s) => s.renameFavorite);
  const removeFavorite = useExplorerStore((s) => s.removeFavorite);
  const pushToast = useExplorerStore((s) => s.pushToast);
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
  const [copiedPath, setCopiedPath] = useState(false);
  const [acItems, setAcItems] = useState<SubfolderEntry[]>([]);
  const [acIdx, setAcIdx] = useState(-1);
  const addressInputRef = useRef<HTMLInputElement>(null);

  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
    sourceKey?: string;
    trigger?: HTMLElement;
  } | null>(null);
  const crumbRequestRef = useRef(0);
  const [renamingBmId, setRenamingBmId] = useState<string | null>(null);
  const [bmDraft, setBmDraft] = useState("");

  useEffect(() => {
    setAddressDraft(activeTab.path);
    setEditingAddress(false);
    setAcItems([]);
    setAcIdx(-1);
    // A subfolder menu still loading belongs to the previous location
    crumbRequestRef.current++;
  }, [activeTab.path, activeTab.id, activePane.id, activeGroupId]);

  // Only a new request starts editing, not a later change of the path
  const handledFocusSeqRef = useRef(addressFocusSeq);
  useEffect(() => {
    if (addressFocusSeq === handledFocusSeqRef.current) return;
    handledFocusSeqRef.current = addressFocusSeq;
    setAddressDraft(activeTab.path);
    setEditingAddress(true);
  }, [addressFocusSeq, activeTab.path]);

  useEffect(() => {
    if (editingAddress && addressInputRef.current) {
      addressInputRef.current.focus();
      addressInputRef.current.select();
    }
  }, [editingAddress]);

  // Address bar path autocomplete (Tab / Arrow keys)
  useEffect(() => {
    if (!editingAddress) {
      setAcItems([]);
      setAcIdx(-1);
      return;
    }
    const raw = addressDraft.trim().replace(/\//g, "\\");
    if (!raw || raw.startsWith("::")) {
      setAcItems([]);
      return;
    }
    const lastSlash = raw.lastIndexOf("\\");
    if (lastSlash < 0) {
      setAcItems([]);
      return;
    }
    const baseDir = lastSlash === 2 && raw[1] === ":" ? raw.slice(0, 3) : raw.slice(0, lastSlash);
    const prefix = raw.slice(lastSlash + 1).toLowerCase();
    if (!baseDir) {
      setAcItems([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .listSubfolders(baseDir, showHidden)
        .then((subs) => {
          if (cancelled) return;
          const matched = prefix
            ? subs.filter((s) => s.name.toLowerCase().startsWith(prefix))
            : subs;
          setAcItems(matched.slice(0, 12));
          setAcIdx(-1);
        })
        .catch(() => {
          if (!cancelled) setAcItems([]);
        });
    }, 90);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [editingAddress, addressDraft, showHidden]);

  const parentDir = useMemo(() => getParentDir(activeTab.path), [activeTab.path]);
  const breadcrumbs = useMemo(
    () => splitBreadcrumbs(activeTab.path),
    [activeTab.path]
  );
  const folderIcon = shellTypes["__dir__"]?.smallIcon;
  const activePathKey = normalizePathKey(activeTab.path);

  const currentBookmark = useMemo(() => {
    return favorites.find((f) => normalizePathKey(f.path) === activePathKey) ?? null;
  }, [favorites, activePathKey]);

  // Icons of the bookmarked places themselves (Downloads, a drive, ...), by path key
  const [bookmarkIcons, setBookmarkIcons] = useState<Record<string, string>>({});
  const bookmarkIconsRef = useRef(bookmarkIcons);
  bookmarkIconsRef.current = bookmarkIcons;
  // `drives` is a dependency so that a drive plugged in later gets its icon then
  useEffect(() => {
    let cancelled = false;
    for (const { path } of favorites) {
      const key = normalizePathKey(path);
      if (isPcPath(path) || isZipVirtualPath(path) || bookmarkIconsRef.current[key]) continue;
      // One request per path: an unreachable share must not hold up the others
      api
        .getPathIcons([key])
        .then((icons) => {
          const url = icons[key];
          if (!cancelled && url) setBookmarkIcons((prev) => ({ ...prev, [key]: url }));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [favorites, drives]);

  const toggleCurrentBookmark = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (currentBookmark) {
      removeFavorite(currentBookmark.id);
    } else {
      addFavorite(activeTab.title, activeTab.path);
    }
  };

  const copyCurrentPath = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard
      .writeText(activeTab.path)
      .then(() => {
        setCopiedPath(true);
        pushToast("パスをコピーしました", "info");
        setTimeout(() => setCopiedPath(false), 1400);
      })
      .catch(() => {});
  };

  const openHistoryMenu = (e: React.MouseEvent, mode: "back" | "forward") => {
    e.preventDefault();
    e.stopPropagation();
    const indices: number[] = [];
    if (mode === "back") {
      for (let i = activeTab.historyIndex - 1; i >= 0; i--) indices.push(i);
    } else {
      for (
        let i = activeTab.historyIndex + 1;
        i < activeTab.history.length;
        i++
      ) {
        indices.push(i);
      }
    }
    if (indices.length === 0) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({
      x: rect.left,
      y: rect.bottom + 3,
      items: [
        {
          type: "label",
          label: mode === "back" ? "戻る履歴" : "進む履歴",
        },
        ...indices.slice(0, 16).map((idx) => {
          const p = activeTab.history[idx];
          return {
            label: getTabTitle(p),
            icon: <History size={13} />,
            onClick: () => jumpHistory(activePane.id, idx),
          };
        }),
      ],
    });
  };

  const openCrumbSubfolders = async (
    e: React.MouseEvent,
    crumbPath: string,
    nextPath?: string
  ) => {
    e.stopPropagation();
    const sourceKey = `crumb:${crumbPath}`;
    const trigger = e.currentTarget as HTMLElement;
    const request = ++crumbRequestRef.current;
    if (menu?.sourceKey === sourceKey) {
      setMenu(null);
      return;
    }
    const rect = trigger.getBoundingClientRect();
    if (isPcPath(crumbPath)) {
      if (drives.length === 0) return;
      setMenu({
        x: rect.left,
        y: rect.bottom + 3,
        sourceKey,
        trigger,
        items: drives.map((d) => ({
          label: `${d.label} (${d.letter})`,
          icon: <HardDrive size={13} />,
          onClick: () => navigateTab(activePane.id, d.path),
        })),
      });
      return;
    }
    try {
      const subs = await api.listSubfolders(crumbPath, showHidden);
      if (request !== crumbRequestRef.current) return;
      if (subs.length === 0) {
        pushToast("サブフォルダーはありません", "info");
        return;
      }
      const nextNorm = nextPath ? normalizePathKey(nextPath) : "";
      setMenu({
        x: rect.left,
        y: rect.bottom + 3,
        sourceKey,
        trigger,
        items: subs.slice(0, 60).map((sub) => {
          const isCurrentBranch = normalizePathKey(sub.path) === nextNorm;
          return {
            label: sub.name,
            icon: isCurrentBranch ? (
              <Check size={13} color="var(--accent)" />
            ) : folderIcon ? (
              <img src={folderIcon} alt="" width={14} height={14} draggable={false} />
            ) : (
              <Folder size={13} color="#e5a93c" />
            ),
            onClick: () => navigateTab(activePane.id, sub.path),
          };
        }),
      });
    } catch {
      // ignore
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
    setMenu({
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

  const commitAddressNavigate = (targetRaw: string) => {
    setEditingAddress(false);
    setAcItems([]);
    const raw = targetRaw.trim();
    if (!raw) return;
    if (raw.toLowerCase() === "pc") {
      navigateTab(activePane.id, PC_PATH);
    } else {
      navigateTab(activePane.id, raw);
    }
  };

  const recursiveOn = Boolean(activeTab.recursiveSearch);

  return (
    <>
      <div className="explorer-navbar">
        <button
          type="button"
          className="nav-ghost-btn"
          title="戻る (Alt+← / 右クリックで履歴)"
          disabled={activeTab.historyIndex <= 0}
          onClick={() => goBack(activePane.id)}
          onContextMenu={(e) => openHistoryMenu(e, "back")}
        >
          <ArrowLeft size={16} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          className="nav-ghost-btn"
          title="進む (Alt+→ / 右クリックで履歴)"
          disabled={activeTab.historyIndex >= activeTab.history.length - 1}
          onClick={() => goForward(activePane.id)}
          onContextMenu={(e) => openHistoryMenu(e, "forward")}
        >
          <ArrowRight size={16} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          className="nav-ghost-btn"
          title="上のフォルダーへ (Backspace / 余白ダブルクリック)"
          disabled={!parentDir}
          onClick={() => parentDir && navigateTab(activePane.id, parentDir)}
        >
          <ArrowUp size={16} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          className="nav-ghost-btn"
          title="最新の情報に更新 (F5)"
          onClick={() => {
            api.invalidateOverlays([activeTab.path]).catch(() => {});
            triggerPaneRefresh(activePane.id);
            void refreshDrives();
          }}
        >
          <RefreshCw size={14} strokeWidth={1.75} />
        </button>

        {/* Close Duplicate Tabs [X] button */}
        <button
          type="button"
          className={`nav-ghost-btn dup-btn${dupCount > 0 ? " has-dup" : ""}`}
          title={
            dupCount > 0
              ? `重複しているタブを一括で閉じる (${dupCount}件 / ロックタブ保護)`
              : "重複しているタブを一括で閉じる"
          }
          onClick={() => removeDuplicateTabsAll()}
        >
          <X size={15} strokeWidth={2} />
          {dupCount > 0 && <span className="dup-badge-dot">{dupCount}</span>}
        </button>

        {/* Address Bar with breadcrumbs + Tab autocomplete dropdown */}
        <div
          className="address-bar"
          title="クリックまたは Ctrl+L でパスを直接入力（Tab でフォルダー補完）"
          onClick={() => {
            if (!editingAddress) {
              setAddressDraft(activeTab.path);
              setEditingAddress(true);
            }
          }}
        >
          {isPcPath(activeTab.path) ? (
            <Monitor
              size={15}
              color="var(--accent)"
              style={{ flexShrink: 0 }}
            />
          ) : isZipVirtualPath(activeTab.path) ? (
            <Archive
              size={15}
              color="var(--accent)"
              style={{ flexShrink: 0 }}
            />
          ) : folderIcon ? (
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
              ref={addressInputRef}
              className="address-input"
              value={addressDraft}
              onChange={(e) => setAddressDraft(e.target.value)}
              onBlur={() => {
                setTimeout(() => {
                  setEditingAddress(false);
                  setAcItems([]);
                }, 140);
              }}
              onKeyDown={(e) => {
                if (isComposingKey(e)) return;
                if (e.key === "ArrowDown" && acItems.length > 0) {
                  e.preventDefault();
                  setAcIdx((i) => (i + 1) % acItems.length);
                } else if (e.key === "ArrowUp" && acItems.length > 0) {
                  e.preventDefault();
                  setAcIdx((i) => (i - 1 + acItems.length) % acItems.length);
                } else if (e.key === "Tab" && acItems.length > 0) {
                  e.preventDefault();
                  const pick = acItems[acIdx >= 0 ? acIdx : 0];
                  if (pick) {
                    setAddressDraft(pick.path + "\\");
                    setAcIdx(-1);
                  }
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  const pick = acIdx >= 0 ? acItems[acIdx] : null;
                  commitAddressNavigate(pick ? pick.path : addressDraft);
                } else if (e.key === "Escape") {
                  setEditingAddress(false);
                  setAcItems([]);
                }
              }}
            />
          ) : (
            <div className="breadcrumbs">
              {breadcrumbs.map((c, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                const nextCrumb = breadcrumbs[idx + 1];
                const sourceKey = `crumb:${c.path}`;
                return (
                  <React.Fragment key={c.path}>
                    <button
                      type="button"
                      className={`crumb-btn${isLast ? " last" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        navigateTab(activePane.id, c.path);
                      }}
                    >
                      {c.label}
                    </button>
                    <button
                      type="button"
                      className={`crumb-sep-btn${
                        menu?.sourceKey === sourceKey ? " open" : ""
                      }`}
                      title={`${c.label} のサブフォルダーを表示`}
                      onClick={(e) =>
                        openCrumbSubfolders(e, c.path, nextCrumb?.path)
                      }
                    >
                      <ChevronRight size={12} />
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          )}

          {editingAddress && acItems.length > 0 && (
            <div className="address-ac-dropdown">
              {acItems.map((sub, i) => (
                <button
                  key={sub.path}
                  type="button"
                  className={`address-ac-item${i === acIdx ? " active" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitAddressNavigate(sub.path);
                  }}
                >
                  {folderIcon ? (
                    <img src={folderIcon} alt="" width={14} height={14} draggable={false} />
                  ) : (
                    <Folder size={13} color="#e5a93c" />
                  )}
                  <span className="truncate">{sub.path}</span>
                </button>
              ))}
            </div>
          )}

          <div className="address-actions">
            <button
              type="button"
              className={`address-icon-btn${copiedPath ? " copied" : ""}`}
              title="現在のパスをコピー"
              onClick={copyCurrentPath}
            >
              {copiedPath ? <Check size={13.5} /> : <Copy size={13} />}
            </button>
            <button
              type="button"
              className={`address-icon-btn${currentBookmark ? " bookmarked" : ""}`}
              title={
                currentBookmark
                  ? "このフォルダーをブックマークから削除"
                  : "このフォルダーをブックマークに追加"
              }
              onClick={toggleCurrentBookmark}
            >
              <Star
                size={14}
                strokeWidth={1.75}
                fill={currentBookmark ? "currentColor" : "none"}
              />
            </button>
          </div>
        </div>

        {/* Filter / Recursive Search Box */}
        <div
          className={`search-box${activeTab.filterQuery ? " has-query" : ""}${
            recursiveOn ? " recursive" : ""
          }`}
        >
          <button
            type="button"
            className={`search-mode-btn${recursiveOn ? " active" : ""}`}
            title={
              recursiveOn
                ? "サブフォルダー横断検索 ON（例: *.png / ext:pdf / size:>10mb / modified:>7d / content:キーワード / type:dir）"
                : "クリックでサブフォルダー横断検索（再帰検索・内容検索）に切替"
            }
            onClick={() => setTabRecursiveSearch(activePane.id, !recursiveOn)}
          >
            <FolderSearch size={13.5} />
          </button>
          <input
            id="global-filter-input"
            className="search-input"
            placeholder={
              recursiveOn
                ? "再帰検索 (*.png, modified:>7d, content:語句)"
                : "フィルタ (Ctrl+F / *.ext / modified:>7d)"
            }
            value={activeTab.filterQuery}
            onChange={(e) => setTabFilter(activePane.id, e.target.value)}
            onKeyDown={(e) => {
              if (isComposingKey(e)) return;
              if (e.key === "Escape") {
                setTabFilter(activePane.id, "");
                setTabRecursiveSearch(activePane.id, false);
                (e.currentTarget as HTMLInputElement).blur();
              } else if (e.key === "Enter" && activeTab.filterQuery.trim() && !recursiveOn) {
                setTabRecursiveSearch(activePane.id, true);
              }
            }}
          />
          {activeTab.filterQuery ? (
            <button
              type="button"
              className="search-clear-btn"
              title="クリア (Esc)"
              onClick={() => {
                setTabFilter(activePane.id, "");
                setTabRecursiveSearch(activePane.id, false);
              }}
            >
              <X size={13} />
            </button>
          ) : (
            <Search
              size={13}
              style={{ color: "var(--text-muted)", flexShrink: 0 }}
            />
          )}
        </div>
      </div>

      {/* Row 3: Bookmark Bar — only shown when at least 1 bookmark exists */}
      {favorites.length > 0 && (
        <div className="bookmark-bar" data-drop-bookmark="1">
          {favorites.map((fav) => {
            const isRenaming = renamingBmId === fav.id;
            const favKey = normalizePathKey(fav.path);
            const isCur = favKey === activePathKey;
            const favIcon = bookmarkIcons[favKey] ?? folderIcon;
            return (
              <div
                key={fav.id}
                data-drop-dir={fav.path}
                className={`bookmark-item${isCur ? " current" : ""}`}
                title={`${fav.path}\n（クリックで移動 / 中クリックで新規タブ / 右クリックで編集）`}
                onClick={(e) => !isRenaming && openBookmark(fav.path, e)}
                onAuxClick={(e) => {
                  if (e.button === 1 && !isRenaming) openBookmark(fav.path, e);
                }}
                onContextMenu={(e) => openItemContextMenu(e, fav)}
              >
                {isPcPath(fav.path) ? (
                  <Monitor size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
                ) : isZipVirtualPath(fav.path) ? (
                  <Archive size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
                ) : favIcon ? (
                  <img
                    src={favIcon}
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
                      if (isComposingKey(e)) return;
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

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.items}
          trigger={menu.trigger}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
};
