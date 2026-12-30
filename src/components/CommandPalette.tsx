import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Clock,
  Columns2,
  Eye,
  Folder,
  FolderOutput,
  FolderPlus,
  HardDrive,
  History,
  Layers,
  LocateFixed,
  Monitor,
  Moon,
  PanelRight,
  Pencil,
  Redo2,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Star,
  Sun,
  Terminal,
  Trash2,
  Undo2,
} from "lucide-react";
import { useExplorerStore, visiblePaneCount } from "../store/explorerStore";
import type { DriveInfo, QuickAccessItem } from "../types";
import { useModalA11y } from "../utils/useModalA11y";
import { formatTime, getTabTitle, normalizePathKey, PC_PATH } from "../utils";

interface CommandPaletteProps {
  quickItems: QuickAccessItem[];
  drives: DriveInfo[];
}

interface PaletteEntry {
  id: string;
  title: string;
  subtitle?: string;
  tag: string;
  shortcut?: string;
  icon: React.ReactNode;
  keywords: string;
  run: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  quickItems,
  drives,
}) => {
  const open = useExplorerStore((s) => s.commandPaletteOpen);
  const paletteTab = useExplorerStore((s) => s.commandPaletteTab);
  const setOpen = useExplorerStore((s) => s.setCommandPaletteOpen);
  const setPaletteTab = useExplorerStore((s) => s.setCommandPaletteTab);
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const favorites = useExplorerStore((s) => s.favorites);
  const recentPaths = useExplorerStore((s) => s.recentPaths);
  const layout = useExplorerStore((s) => s.layout);
  const resolvedTheme = useExplorerStore((s) => s.resolvedTheme);
  const undoStack = useExplorerStore((s) => s.undoStack);
  const redoStack = useExplorerStore((s) => s.redoStack);
  const operationLog = useExplorerStore((s) => s.operationLog);
  const undoRedoBusy = useExplorerStore((s) => s.undoRedoBusy);

  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const setActiveGroup = useExplorerStore((s) => s.setActiveGroup);
  const setActiveTab = useExplorerStore((s) => s.setActiveTab);
  const setLayout = useExplorerStore((s) => s.setLayout);
  const setThemeMode = useExplorerStore((s) => s.setThemeMode);
  const toggleDetailsPane = useExplorerStore((s) => s.toggleDetailsPane);
  const toggleSyncTreeWithPath = useExplorerStore((s) => s.toggleSyncTreeWithPath);
  const toggleFolderSizes = useExplorerStore((s) => s.toggleFolderSizes);
  const toggleSizeBars = useExplorerStore((s) => s.toggleSizeBars);
  const toggleHidden = useExplorerStore((s) => s.toggleHidden);
  const removeDuplicateTabsAll = useExplorerStore((s) => s.removeDuplicateTabsAll);
  const swapPanes = useExplorerStore((s) => s.swapPanes);
  const reopenClosedTab = useExplorerStore((s) => s.reopenClosedTab);
  const dispatchPaneCommand = useExplorerStore((s) => s.dispatchPaneCommand);
  const setSettingsOpen = useExplorerStore((s) => s.setSettingsOpen);
  const undoOperation = useExplorerStore((s) => s.undoOperation);
  const redoOperation = useExplorerStore((s) => s.redoOperation);
  const clearOperationHistory = useExplorerStore((s) => s.clearOperationHistory);

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useModalA11y(open, cardRef, () => setOpen(false));

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIdx(0);
      inputRef.current?.focus();
    }
  }, [open, paletteTab]);

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const activePane =
    activeGroup.panes.find((p) => p.id === activeGroup.activePaneId) ??
    activeGroup.panes[0];

  const allEntries = useMemo<PaletteEntry[]>(() => {
    const items: PaletteEntry[] = [];
    const seenPath = new Set<string>();

    // PC shortcut
    items.push({
      id: "sys:pc",
      title: "PC（デバイスとドライブ）",
      subtitle: "すべてのドライブ容量と一覧を表示",
      tag: "システム",
      icon: <Monitor size={14} />,
      keywords: "pc computer drives デバイス ドライブ",
      run: () => navigateTab(activePane.id, PC_PATH),
    });

    // Undo / Redo & History commands
    const lastUndo = undoStack[undoStack.length - 1];
    const lastRedo = redoStack[redoStack.length - 1];
    if (lastUndo) {
      items.push({
        id: "act:undo",
        title: `元に戻す: ${lastUndo.label}`,
        subtitle: lastUndo.detail,
        tag: "操作",
        shortcut: "Ctrl+Z",
        icon: <Undo2 size={14} />,
        keywords: `undo 元に戻す アンドゥ ${lastUndo.label}`,
        run: () => {
          void undoOperation();
        },
      });
    }
    if (lastRedo) {
      items.push({
        id: "act:redo",
        title: `やり直し: ${lastRedo.label}`,
        subtitle: lastRedo.detail,
        tag: "操作",
        shortcut: "Ctrl+Y",
        icon: <Redo2 size={14} />,
        keywords: `redo やり直し リドゥ ${lastRedo.label}`,
        run: () => {
          void redoOperation();
        },
      });
    }

    items.push({
      id: "act:open-history",
      title: `操作履歴を表示 (${operationLog.length} 件)`,
      subtitle: "ファイルの移動・コピー・リネーム・削除・アンドゥ履歴を確認",
      tag: "履歴",
      shortcut: "Ctrl+H",
      icon: <History size={14} />,
      keywords: "history log undo redo 操作履歴 履歴 ログ",
      run: () => setOpen(true, "history"),
    });

    // 1. Open tabs across all groups & visible panes
    for (const g of tabGroups) {
      const panes = g.panes.slice(0, visiblePaneCount(layout));
      panes.forEach((p, pi) => {
        for (const t of p.tabs) {
          items.push({
            id: `tab:${g.id}:${p.id}:${t.id}`,
            title: t.title,
            subtitle: `${g.name} / ペイン${pi + 1} — ${t.path}`,
            tag: "タブ",
            icon: <Layers size={14} />,
            keywords: `${t.title} ${t.path} ${g.name} tab`,
            run: () => {
              setActiveGroup(g.id);
              setActiveTab(p.id, t.id);
            },
          });
        }
      });
    }

    // 2. Bookmarks
    for (const f of favorites) {
      const k = normalizePathKey(f.path);
      seenPath.add(k);
      items.push({
        id: `fav:${f.id}`,
        title: f.name,
        subtitle: f.path,
        tag: "ブックマーク",
        icon: <Star size={14} />,
        keywords: `${f.name} ${f.path} bookmark favorite`,
        run: () => navigateTab(activePane.id, f.path),
      });
    }

    // 3. Quick Access & Drives
    for (const q of quickItems) {
      const k = normalizePathKey(q.path);
      if (seenPath.has(k)) continue;
      seenPath.add(k);
      items.push({
        id: `qa:${q.path}`,
        title: q.name,
        subtitle: q.path,
        tag: "クイック",
        icon: <Folder size={14} />,
        keywords: `${q.name} ${q.path} quick`,
        run: () => navigateTab(activePane.id, q.path),
      });
    }

    for (const d of drives) {
      const k = normalizePathKey(d.path);
      if (seenPath.has(k)) continue;
      seenPath.add(k);
      items.push({
        id: `drv:${d.path}`,
        title: `${d.label} (${d.letter})`,
        subtitle: d.path,
        tag: "ドライブ",
        icon: <HardDrive size={14} />,
        keywords: `${d.label} ${d.letter} ${d.path} drive`,
        run: () => navigateTab(activePane.id, d.path),
      });
    }

    // 4. Recent folders
    for (const rp of recentPaths) {
      const k = normalizePathKey(rp);
      if (seenPath.has(k)) continue;
      seenPath.add(k);
      items.push({
        id: `rec:${rp}`,
        title: getTabTitle(rp),
        subtitle: rp,
        tag: "最近",
        icon: <Clock size={14} />,
        keywords: `${getTabTitle(rp)} ${rp} recent`,
        run: () => navigateTab(activePane.id, rp),
      });
    }

    // 5. Actions
    const actions: PaletteEntry[] = [
      {
        id: "act:theme",
        title:
          resolvedTheme === "dark"
            ? "ライトモードに切り替え"
            : "ダークモードに切り替え",
        tag: "表示",
        icon: resolvedTheme === "dark" ? <Sun size={14} /> : <Moon size={14} />,
        keywords: "theme dark light テーマ ダーク ライト",
        run: () => setThemeMode(resolvedTheme === "dark" ? "light" : "dark"),
      },
      {
        id: "act:new-folder",
        title: "新規フォルダーを作成",
        tag: "操作",
        shortcut: "Ctrl+Shift+N",
        icon: <FolderPlus size={14} />,
        keywords: "new folder mkdir 新規 フォルダー",
        run: () => dispatchPaneCommand("newFolder"),
      },
      {
        id: "act:terminal",
        title: "現在のフォルダーでターミナルを開く",
        tag: "操作",
        icon: <Terminal size={14} />,
        keywords: "terminal powershell cmd ターミナル",
        run: () => dispatchPaneCommand("openTerminal"),
      },
      {
        id: "act:dedup",
        title: "重複しているタブを一括で閉じる",
        tag: "操作",
        icon: <Sparkles size={14} />,
        keywords: "duplicate dedup tab 重複 タブ 閉じる",
        run: () => removeDuplicateTabsAll(),
      },
      {
        id: "act:reopen-tab",
        title: "閉じたタブを復元",
        tag: "操作",
        icon: <RotateCcw size={14} />,
        keywords: "reopen closed tab restore 閉じた タブ 復元",
        run: () => reopenClosedTab(activePane.id),
      },
      {
        id: "act:track-folder",
        title: "左サイドバーで開いているフォルダーを追跡 ON/OFF",
        tag: "表示",
        icon: <LocateFixed size={14} />,
        keywords: "sync tree sidebar track 追跡 追従 サイドバー ツリー",
        run: () => toggleSyncTreeWithPath(),
      },
      {
        id: "act:details",
        title: "詳細ウィンドウの表示切替",
        tag: "表示",
        shortcut: "Alt+P",
        icon: <PanelRight size={14} />,
        keywords: "details inspector preview 詳細 パネル",
        run: () => toggleDetailsPane(),
      },
      {
        id: "act:quick-preview",
        title: "選択中のファイルをクイックプレビュー",
        tag: "操作",
        shortcut: "Space",
        icon: <Eye size={14} />,
        keywords: "preview quicklook プレビュー 表示",
        run: () => dispatchPaneCommand("quickPreview"),
      },
      {
        id: "act:batch-rename",
        title: "選択項目を一括リネーム",
        tag: "操作",
        shortcut: "F2",
        icon: <Pencil size={14} />,
        keywords: "batch rename 一括 リネーム 名前変更",
        run: () => dispatchPaneCommand("batchRename"),
      },
      {
        id: "act:send-copy",
        title: "選択項目を反対ペインへコピー",
        tag: "2ペイン",
        shortcut: "Alt+C",
        icon: <ArrowLeftRight size={14} />,
        keywords: "copy other pane 反対ペイン コピー",
        run: () => dispatchPaneCommand("sendToOtherPaneCopy"),
      },
      {
        id: "act:send-move",
        title: "選択項目を反対ペインへ移動",
        tag: "2ペイン",
        shortcut: "Alt+M",
        icon: <ArrowLeftRight size={14} />,
        keywords: "move other pane 反対ペイン 移動",
        run: () => dispatchPaneCommand("sendToOtherPaneMove"),
      },
      {
        id: "act:zip-view",
        title: "選択中の ZIP を中身表示 / 展開",
        tag: "ZIP",
        icon: <FolderOutput size={14} />,
        keywords: "zip extract unzip 展開 解凍",
        run: () => dispatchPaneCommand("viewZip"),
      },
      {
        id: "act:swap",
        title: "左右ペインを入れ替え",
        tag: "操作",
        icon: <ArrowLeftRight size={14} />,
        keywords: "swap panes ペイン 入れ替え",
        run: () => swapPanes(),
      },
      {
        id: "act:layout-1",
        title: "画面分割: 1画面",
        tag: "レイアウト",
        shortcut: "Ctrl+1",
        icon: <Columns2 size={14} />,
        keywords: "layout 1 single 分割 1画面",
        run: () => setLayout("1"),
      },
      {
        id: "act:layout-2h",
        title: "画面分割: 左右2分割",
        tag: "レイアウト",
        shortcut: "Ctrl+2",
        icon: <Columns2 size={14} />,
        keywords: "layout 2h split 分割 左右 2画面",
        run: () => setLayout("2h"),
      },
      {
        id: "act:layout-2v",
        title: "画面分割: 上下2分割",
        tag: "レイアウト",
        shortcut: "Ctrl+3",
        icon: <Columns2 size={14} />,
        keywords: "layout 2v split 分割 上下 2画面",
        run: () => setLayout("2v"),
      },
      {
        id: "act:layout-4",
        title: "画面分割: 4分割 (2×2)",
        tag: "レイアウト",
        shortcut: "Ctrl+4",
        icon: <Columns2 size={14} />,
        keywords: "layout 4 quad 分割 4画面",
        run: () => setLayout("4"),
      },
      {
        id: "act:sizebars",
        title: "相対サイズバーの表示切替",
        tag: "表示",
        icon: <Sparkles size={14} />,
        keywords: "size bar サイズバー",
        run: () => toggleSizeBars(),
      },
      {
        id: "act:foldersize",
        title: "フォルダーサイズ表示の切替",
        tag: "表示",
        icon: <Folder size={14} />,
        keywords: "folder size フォルダーサイズ",
        run: () => toggleFolderSizes(),
      },
      {
        id: "act:hidden",
        title: "隠しファイルの表示切替",
        tag: "表示",
        icon: <Folder size={14} />,
        keywords: "hidden 隠しファイル",
        run: () => toggleHidden(),
      },
      {
        id: "act:settings",
        title: "設定を開く（外観・マウスジェスチャ・ショートカット）",
        tag: "設定",
        icon: <Settings size={14} />,
        keywords: "settings gesture shortcut 設定 ジェスチャ",
        run: () => setSettingsOpen(true),
      },
    ];

    return [...items, ...actions];
  }, [
    tabGroups,
    favorites,
    quickItems,
    drives,
    recentPaths,
    layout,
    resolvedTheme,
    undoStack,
    redoStack,
    operationLog.length,
    activePane.id,
    navigateTab,
    setActiveGroup,
    setActiveTab,
    setLayout,
    setThemeMode,
    toggleDetailsPane,
    toggleSyncTreeWithPath,
    toggleFolderSizes,
    toggleSizeBars,
    toggleHidden,
    removeDuplicateTabsAll,
    swapPanes,
    reopenClosedTab,
    dispatchPaneCommand,
    setSettingsOpen,
    undoOperation,
    redoOperation,
    setOpen,
  ]);

  const filteredAll = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allEntries.slice(0, 32);
    const terms = q.split(/\s+/).filter(Boolean);
    return allEntries
      .filter((item) => {
        const hay = `${item.title} ${item.subtitle ?? ""} ${item.keywords} ${item.tag}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 32);
  }, [allEntries, query]);

  const filteredHistory = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return operationLog;
    return operationLog.filter((item) =>
      `${item.label} ${item.detail} ${item.kind}`.toLowerCase().includes(q)
    );
  }, [operationLog, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, paletteTab]);

  if (!open) return null;

  const executeSelected = (idx: number) => {
    if (paletteTab === "all") {
      const target = filteredAll[idx];
      if (!target) return;
      if (target.id === "act:open-history") {
        setPaletteTab("history");
        return;
      }
      setOpen(false);
      target.run();
    } else {
      const target = filteredHistory[idx];
      if (target?.detail) {
        setOpen(false);
        navigateTab(activePane.id, target.detail);
      }
    }
  };

  const activeLen =
    paletteTab === "all" ? filteredAll.length : filteredHistory.length;

  return (
    <div
      className="palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="コマンドパレット"
      onMouseDown={() => setOpen(false)}
    >
      <div ref={cardRef} className="palette-card" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input-row">
          {paletteTab === "history" ? (
            <History size={16} color="var(--accent)" />
          ) : (
            <Search size={16} color="var(--accent)" />
          )}
          <input
            ref={inputRef}
            className="palette-input"
            placeholder={
              paletteTab === "history"
                ? "操作履歴を検索（ファイル名・パス・操作種別）..."
                : "フォルダー、タブ、コマンド、操作履歴を検索..."
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIdx((i) => (activeLen > 0 ? (i + 1) % activeLen : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIdx((i) =>
                  activeLen > 0 ? (i - 1 + activeLen) % activeLen : 0
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                executeSelected(selectedIdx);
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>

        {/* Mode Tabs + Undo / Redo Quick Controls */}
        <div className="palette-tabs">
          <div className="palette-tabs-left">
            <button
              type="button"
              className={`palette-tab-btn${paletteTab === "all" ? " active" : ""}`}
              onClick={() => setPaletteTab("all")}
            >
              <Search size={12} />
              <span>コマンド・移動</span>
            </button>
            <button
              type="button"
              className={`palette-tab-btn${
                paletteTab === "history" ? " active" : ""
              }`}
              onClick={() => setPaletteTab("history")}
            >
              <History size={12} />
              <span>操作履歴 ({operationLog.length})</span>
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <button
              type="button"
              className="palette-tab-btn"
              disabled={undoStack.length === 0 || undoRedoBusy}
              title="最後の操作を元に戻す (Ctrl+Z)"
              onClick={() => void undoOperation()}
            >
              <Undo2 size={12} />
              <span>戻す ({undoStack.length})</span>
            </button>
            <button
              type="button"
              className="palette-tab-btn"
              disabled={redoStack.length === 0 || undoRedoBusy}
              title="元に戻した操作をやり直す (Ctrl+Y)"
              onClick={() => void redoOperation()}
            >
              <Redo2 size={12} />
              <span>やり直し ({redoStack.length})</span>
            </button>
            {paletteTab === "history" && operationLog.length > 0 && (
              <button
                type="button"
                className="palette-tab-btn"
                title="履歴をクリア"
                onClick={clearOperationHistory}
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        </div>

        <div className="palette-list">
          {paletteTab === "all" ? (
            filteredAll.length === 0 ? (
              <div
                style={{
                  padding: "24px 12px",
                  textAlign: "center",
                  color: "var(--text-muted)",
                }}
              >
                一致する項目が見つかりませんでした
              </div>
            ) : (
              filteredAll.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  className={`palette-item${
                    idx === selectedIdx ? " active" : ""
                  }`}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => executeSelected(idx)}
                >
                  <div className="palette-item-left">
                    <span className="palette-item-icon">{item.icon}</span>
                    <div className="palette-item-text">
                      <span className="palette-item-title">{item.title}</span>
                      {item.subtitle && (
                        <span className="palette-item-sub">{item.subtitle}</span>
                      )}
                    </div>
                  </div>
                  <div className="palette-item-right">
                    {item.shortcut && <kbd>{item.shortcut}</kbd>}
                    <span className="palette-tag">{item.tag}</span>
                  </div>
                </button>
              ))
            )
          ) : filteredHistory.length === 0 ? (
            <div
              style={{
                padding: "28px 14px",
                textAlign: "center",
                color: "var(--text-muted)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
                alignItems: "center",
              }}
            >
              <History size={22} opacity={0.5} />
              <span>ファイル操作の履歴はまだありません</span>
              <span style={{ fontSize: 11 }}>
                作成・名前変更・コピー・移動・ゴミ箱削除を行うとここに記録され、Ctrl+Z / Ctrl+Y で戻せます
              </span>
            </div>
          ) : (
            filteredHistory.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`palette-item${idx === selectedIdx ? " active" : ""}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => executeSelected(idx)}
                title="クリックして対象フォルダーを開く"
              >
                <div className="palette-item-left">
                  <span className="palette-item-icon">
                    {item.action === "undo" ? (
                      <Undo2 size={14} />
                    ) : item.action === "redo" ? (
                      <Redo2 size={14} />
                    ) : (
                      <History size={14} />
                    )}
                  </span>
                  <div className="palette-item-text">
                    <span className="palette-item-title">{item.label}</span>
                    <span className="palette-item-sub">{item.detail}</span>
                  </div>
                </div>
                <div className="palette-item-right">
                  <span className={`history-badge ${item.action}`}>
                    {item.action === "undo"
                      ? "元に戻す"
                      : item.action === "redo"
                      ? "やり直し"
                      : "実行"}
                  </span>
                  <span className="palette-tag">
                    {formatTime(item.timestampMs)}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="palette-footer">
          <span>
            {paletteTab === "history"
              ? "クリック / Enter で対象フォルダーへ移動 • Ctrl+Z で戻す / Ctrl+Y でやり直し"
              : "↑↓ で選択・Enter で移動/実行"}
          </span>
          <span>{activeLen} 件</span>
        </div>
      </div>
    </div>
  );
};
