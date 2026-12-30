import React, { useState } from "react";
import {
  ArrowDownUp,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ClipboardCopy,
  ClipboardPaste,
  Command,
  ExternalLink,
  Eye,
  FolderOutput,
  FolderPlus,
  History,
  LayoutList,
  Lock,
  MoreHorizontal,
  MousePointerClick,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Scissors,
  Sparkles,
  Terminal,
  Trash2,
  Undo2,
} from "lucide-react";
import { GROUP_COLORS, useExplorerStore } from "../store/explorerStore";
import { api } from "../api";
import type { GroupByMode, SortField, TabGroupWorkspace } from "../types";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";

type DropdownKind = "sort" | "view" | "more";

export const CommandBar: React.FC = () => {
  const layout = useExplorerStore((s) => s.layout);
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const showTreePane = useExplorerStore((s) => s.showTreePane);
  const syncTreeWithPath = useExplorerStore((s) => s.syncTreeWithPath);
  const showDetailsPane = useExplorerStore((s) => s.showDetailsPane);
  const showHidden = useExplorerStore((s) => s.showHidden);
  const showFolderSizes = useExplorerStore((s) => s.showFolderSizes);
  const showSizeBars = useExplorerStore((s) => s.showSizeBars);
  const showShellOverlays = useExplorerStore((s) => s.showShellOverlays);
  const themeMode = useExplorerStore((s) => s.themeMode);
  const listDensity = useExplorerStore((s) => s.listDensity);
  const paneSelections = useExplorerStore((s) => s.paneSelections);
  const undoStack = useExplorerStore((s) => s.undoStack);
  const redoStack = useExplorerStore((s) => s.redoStack);
  const undoRedoBusy = useExplorerStore((s) => s.undoRedoBusy);

  const toggleTreePane = useExplorerStore((s) => s.toggleTreePane);
  const toggleSyncTreeWithPath = useExplorerStore((s) => s.toggleSyncTreeWithPath);
  const toggleDetailsPane = useExplorerStore((s) => s.toggleDetailsPane);
  const toggleHidden = useExplorerStore((s) => s.toggleHidden);
  const toggleFolderSizes = useExplorerStore((s) => s.toggleFolderSizes);
  const toggleSizeBars = useExplorerStore((s) => s.toggleSizeBars);
  const toggleShellOverlays = useExplorerStore((s) => s.toggleShellOverlays);
  const setThemeMode = useExplorerStore((s) => s.setThemeMode);
  const setListDensity = useExplorerStore((s) => s.setListDensity);
  const setTabViewMode = useExplorerStore((s) => s.setTabViewMode);
  const setTabSort = useExplorerStore((s) => s.setTabSort);
  const setTabGroupBy = useExplorerStore((s) => s.setTabGroupBy);
  const setSettingsOpen = useExplorerStore((s) => s.setSettingsOpen);
  const setCommandPaletteOpen = useExplorerStore((s) => s.setCommandPaletteOpen);
  const undoOperation = useExplorerStore((s) => s.undoOperation);
  const redoOperation = useExplorerStore((s) => s.redoOperation);
  const triggerPaneRefresh = useExplorerStore((s) => s.triggerPaneRefresh);
  const dispatchPaneCommand = useExplorerStore((s) => s.dispatchPaneCommand);
  const togglePinTab = useExplorerStore((s) => s.togglePinTab);
  const reopenClosedTab = useExplorerStore((s) => s.reopenClosedTab);
  const removeDuplicateTabsAll = useExplorerStore((s) => s.removeDuplicateTabsAll);
  const swapPanes = useExplorerStore((s) => s.swapPanes);
  const hasClosedTabs = useExplorerStore((s) => s.closedTabs.length > 0);
  const setActiveGroup = useExplorerStore((s) => s.setActiveGroup);
  const addTabGroup = useExplorerStore((s) => s.addTabGroup);
  const renameTabGroup = useExplorerStore((s) => s.renameTabGroup);
  const setTabGroupColor = useExplorerStore((s) => s.setTabGroupColor);
  const duplicateTabGroup = useExplorerStore((s) => s.duplicateTabGroup);
  const deleteTabGroup = useExplorerStore((s) => s.deleteTabGroup);
  const pushToast = useExplorerStore((s) => s.pushToast);

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const activePane =
    activeGroup.panes.find((p) => p.id === activeGroup.activePaneId) ??
    activeGroup.panes[0];
  const activeTab =
    activePane.tabs.find((t) => t.id === activePane.activeTabId) ??
    activePane.tabs[0];
  const selCount = (paneSelections[activePane.id] ?? []).length;

  const lastUndo = undoStack[undoStack.length - 1];
  const lastRedo = redoStack[redoStack.length - 1];

  const [dropdown, setDropdown] = useState<{
    kind: DropdownKind;
    x: number;
    y: number;
    trigger: HTMLElement;
  } | null>(null);

  const [groupCtx, setGroupCtx] = useState<{
    x: number;
    y: number;
    group: TabGroupWorkspace;
  } | null>(null);

  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const openDropdown = (kind: DropdownKind, el: HTMLElement) => {
    if (dropdown?.kind === kind) {
      setDropdown(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    setDropdown({ kind, x: rect.left, y: rect.bottom + 3, trigger: el });
  };

  const checkIcon = (on: boolean) => (
    <span className="ctx-check">{on ? <Check size={13} /> : null}</span>
  );

  const getDropdownItems = (kind: DropdownKind): ContextMenuItem[] => {
    if (kind === "sort") {
      const fields: { id: SortField; label: string }[] = [
        { id: "name", label: "名前" },
        { id: "size", label: "サイズ" },
        { id: "type", label: "項目の種類" },
        { id: "modified", label: "更新日時" },
      ];
      const groupMode: GroupByMode = activeTab.groupBy ?? "auto";
      return [
        ...fields.map((f) => ({
          label: f.label,
          icon: checkIcon(activeTab.sortField === f.id),
          onClick: () => setTabSort(activePane.id, f.id, activeTab.sortDir),
        })),
        { type: "separator" as const },
        {
          label: "昇順",
          icon: checkIcon(activeTab.sortDir === "asc"),
          onClick: () => setTabSort(activePane.id, activeTab.sortField, "asc"),
        },
        {
          label: "降順",
          icon: checkIcon(activeTab.sortDir === "desc"),
          onClick: () => setTabSort(activePane.id, activeTab.sortField, "desc"),
        },
        { type: "separator" as const },
        { type: "label" as const, label: "グループ化" },
        {
          label: "自動（ダウンロードは日付別）",
          icon: checkIcon(groupMode === "auto"),
          onClick: () => setTabGroupBy(activePane.id, "auto"),
        },
        {
          label: "更新日時でグループ化",
          icon: checkIcon(groupMode === "date"),
          onClick: () => setTabGroupBy(activePane.id, "date"),
        },
        {
          label: "なし",
          icon: checkIcon(groupMode === "none"),
          onClick: () => setTabGroupBy(activePane.id, "none"),
        },
      ];
    }

    if (kind === "view") {
      return [
        { type: "label", label: "レイアウト" },
        {
          label: "詳細",
          icon: checkIcon(activeTab.viewMode === "details"),
          onClick: () => setTabViewMode(activePane.id, "details"),
        },
        {
          label: "中アイコン",
          icon: checkIcon(activeTab.viewMode === "medium"),
          onClick: () => setTabViewMode(activePane.id, "medium"),
        },
        {
          label: "大アイコン",
          icon: checkIcon(activeTab.viewMode === "large"),
          onClick: () => setTabViewMode(activePane.id, "large"),
        },
        { type: "separator" },
        { type: "label", label: "リスト密度" },
        {
          label: "標準",
          icon: checkIcon(listDensity === "comfortable"),
          onClick: () => setListDensity("comfortable"),
        },
        {
          label: "コンパクト",
          icon: checkIcon(listDensity === "compact"),
          onClick: () => setListDensity("compact"),
        },
        { type: "separator" },
        { type: "label", label: "表示オプション" },
        {
          label: "ナビゲーション ウィンドウ",
          icon: checkIcon(showTreePane),
          onClick: toggleTreePane,
        },
        {
          label: "詳細ウィンドウ",
          icon: checkIcon(showDetailsPane),
          shortcut: "Alt+P",
          onClick: toggleDetailsPane,
        },
        {
          label: "フォルダーサイズを表示",
          icon: checkIcon(showFolderSizes),
          onClick: toggleFolderSizes,
        },
        {
          label: "相対サイズバーを表示",
          icon: checkIcon(showSizeBars),
          onClick: toggleSizeBars,
        },
        {
          label: "シェル オーバーレイ (TortoiseGit 等)",
          icon: checkIcon(showShellOverlays),
          onClick: toggleShellOverlays,
        },
        {
          label: "隠しファイルを表示",
          icon: checkIcon(showHidden),
          onClick: toggleHidden,
        },
        { type: "separator" },
        { type: "label", label: "テーマ" },
        {
          label: "ライト",
          icon: checkIcon(themeMode === "light"),
          onClick: () => setThemeMode("light"),
        },
        {
          label: "ダーク",
          icon: checkIcon(themeMode === "dark"),
          onClick: () => setThemeMode("dark"),
        },
        {
          label: "Windows に合わせる",
          icon: checkIcon(themeMode === "system"),
          onClick: () => setThemeMode("system"),
        },
        { type: "separator" },
        {
          label: "フォルダーサイズを再計算",
          icon: <RefreshCw size={13} />,
          disabled: !showFolderSizes,
          onClick: async () => {
            await api.invalidateFolderSizes([]);
            triggerPaneRefresh();
            pushToast("フォルダーサイズを再計算しています...", "info");
          },
        },
      ];
    }

    return [
      {
        label: "コマンドパレット（クイック移動）",
        icon: <Command size={13} />,
        shortcut: "Ctrl+K",
        onClick: () => setCommandPaletteOpen(true, "all"),
      },
      {
        label: "操作履歴を表示",
        icon: <History size={13} />,
        shortcut: "Ctrl+H",
        onClick: () => setCommandPaletteOpen(true, "history"),
      },
      {
        label: "新規フォルダーを作成",
        icon: <FolderPlus size={13} />,
        shortcut: "Ctrl+Shift+N",
        onClick: () => dispatchPaneCommand("newFolder"),
      },
      {
        label: "クイックプレビュー",
        icon: <Eye size={13} />,
        shortcut: "Space",
        onClick: () => dispatchPaneCommand("quickPreview"),
      },
      {
        label: "一括リネーム...",
        icon: <Pencil size={13} />,
        disabled: selCount === 0,
        onClick: () => dispatchPaneCommand("batchRename"),
      },
      { type: "separator" },
      {
        label: "反対ペインへコピー",
        icon: <ArrowLeftRight size={13} />,
        shortcut: "Alt+C",
        disabled: layout === "1" || selCount === 0,
        onClick: () => dispatchPaneCommand("sendToOtherPaneCopy"),
      },
      {
        label: "反対ペインへ移動",
        icon: <ArrowLeftRight size={13} />,
        shortcut: "Alt+M",
        disabled: layout === "1" || selCount === 0,
        onClick: () => dispatchPaneCommand("sendToOtherPaneMove"),
      },
      {
        label: "左右ペインを入れ替え",
        icon: <ArrowLeftRight size={13} />,
        disabled: layout === "1",
        onClick: swapPanes,
      },
      { type: "separator" },
      {
        label: "選択中の ZIP を中身表示 / 展開",
        icon: <FolderOutput size={13} />,
        disabled: selCount === 0,
        onClick: () => dispatchPaneCommand("viewZip"),
      },
      { type: "separator" },
      {
        label: activeTab.pinned
          ? "アクティブタブのロックを解除"
          : "アクティブタブをロック",
        icon: <Lock size={13} />,
        onClick: () => togglePinTab(activePane.id, activeTab.id),
      },
      {
        label: "閉じたタブを復元",
        icon: <RotateCcw size={13} />,
        shortcut: "Ctrl+Shift+T",
        disabled: !hasClosedTabs,
        onClick: () => reopenClosedTab(activePane.id),
      },
      {
        label: "重複タブを一括で閉じる",
        icon: <Sparkles size={13} />,
        onClick: () => removeDuplicateTabsAll(),
      },
      { type: "separator" },
      {
        label: "ターミナルで開く",
        icon: <Terminal size={13} />,
        onClick: () => dispatchPaneCommand("openTerminal"),
      },
      {
        label: "Windows エクスプローラーで開く",
        icon: <ExternalLink size={13} />,
        onClick: () => dispatchPaneCommand("openExplorer"),
      },
      {
        label: "プロパティ",
        onClick: () => dispatchPaneCommand("properties"),
      },
      { type: "separator" },
      {
        label: "左サイドバーで開いているフォルダーを追跡",
        icon: checkIcon(syncTreeWithPath),
        onClick: toggleSyncTreeWithPath,
      },
      {
        label: "設定（外観・マウスジェスチャ・ショートカット）...",
        icon: <MousePointerClick size={13} />,
        onClick: () => setSettingsOpen(true),
      },
    ];
  };

  const startGroupRename = (g: TabGroupWorkspace) => {
    setRenamingGroupId(g.id);
    setRenameDraft(g.name);
  };

  const commitGroupRename = () => {
    if (renamingGroupId && renameDraft.trim()) {
      renameTabGroup(renamingGroupId, renameDraft.trim());
    }
    setRenamingGroupId(null);
  };

  return (
    <>
      <header className="command-bar">
        <button
          type="button"
          className={`cmd-btn icon-only${showTreePane ? " checked" : ""}`}
          title="ナビゲーション ウィンドウの表示切替"
          onClick={toggleTreePane}
        >
          <PanelLeft size={16} strokeWidth={1.65} />
        </button>

        <div className="cmd-divider" />

        <button
          type="button"
          className="cmd-btn icon-only"
          title="切り取り (Ctrl+X / Windows クリップボード連携)"
          disabled={selCount === 0}
          onClick={() => dispatchPaneCommand("cut")}
        >
          <Scissors size={15} strokeWidth={1.65} />
        </button>
        <button
          type="button"
          className="cmd-btn icon-only"
          title="コピー (Ctrl+C / Windows クリップボード連携)"
          disabled={selCount === 0}
          onClick={() => dispatchPaneCommand("copy")}
        >
          <ClipboardCopy size={15} strokeWidth={1.65} />
        </button>
        <button
          type="button"
          className="cmd-btn icon-only"
          title="貼り付け (Ctrl+V / 外部アプリからも貼り付け可能)"
          onClick={() => dispatchPaneCommand("paste")}
        >
          <ClipboardPaste size={15} strokeWidth={1.65} />
        </button>
        <button
          type="button"
          className="cmd-btn icon-only"
          title={selCount > 1 ? "一括リネーム (F2)" : "名前の変更 (F2)"}
          disabled={selCount === 0}
          onClick={() => dispatchPaneCommand("rename")}
        >
          <Pencil size={15} strokeWidth={1.65} />
        </button>
        <button
          type="button"
          className="cmd-btn icon-only"
          title="削除 (Delete)"
          disabled={selCount === 0}
          onClick={() => dispatchPaneCommand("delete")}
        >
          <Trash2 size={15} strokeWidth={1.65} />
        </button>

        <div className="cmd-divider" />

        <button
          type="button"
          className="cmd-btn icon-only"
          title={
            lastUndo
              ? `元に戻す: ${lastUndo.label} (Ctrl+Z)`
              : "元に戻す (Ctrl+Z)"
          }
          disabled={undoStack.length === 0 || undoRedoBusy}
          onClick={() => undoOperation()}
        >
          <Undo2 size={15} strokeWidth={1.65} />
        </button>
        <button
          type="button"
          className="cmd-btn icon-only"
          title={
            lastRedo
              ? `やり直し: ${lastRedo.label} (Ctrl+Y)`
              : "やり直し (Ctrl+Y)"
          }
          disabled={redoStack.length === 0 || undoRedoBusy}
          onClick={() => redoOperation()}
        >
          <Redo2 size={15} strokeWidth={1.65} />
        </button>

        <div className="cmd-divider" />

        <button
          type="button"
          className={`cmd-btn${dropdown?.kind === "sort" ? " open" : ""}`}
          onClick={(e) => openDropdown("sort", e.currentTarget)}
        >
          <ArrowDownUp size={14} strokeWidth={1.65} />
          <span>並べ替え</span>
          <ChevronDown size={12} />
        </button>

        <button
          type="button"
          className={`cmd-btn${dropdown?.kind === "view" ? " open" : ""}`}
          onClick={(e) => openDropdown("view", e.currentTarget)}
        >
          <LayoutList size={14} strokeWidth={1.65} />
          <span>表示</span>
          <ChevronDown size={12} />
        </button>

        <button
          type="button"
          className={`cmd-btn icon-only${dropdown?.kind === "more" ? " open" : ""}`}
          title="その他のツール・コマンド・ZIP・一括リネーム・設定"
          onClick={(e) => openDropdown("more", e.currentTarget)}
        >
          <MoreHorizontal size={16} strokeWidth={1.75} />
        </button>

        <div className="cmd-spacer" />

        <button
          type="button"
          className={`cmd-btn${showDetailsPane ? " checked" : ""}`}
          title="詳細ウィンドウの表示切替 (Alt+P)"
          onClick={toggleDetailsPane}
        >
          <PanelRight size={15} strokeWidth={1.65} />
          <span>詳細</span>
        </button>

        <div className="cmd-divider" />

        <div
          className="tabgroup-bar"
          title="タブグループ（ダブルクリックで名前変更 / 右クリックでカラー・複製・削除）"
        >
          {tabGroups.map((g) => {
            const isActive = g.id === activeGroupId;
            const isRenaming = renamingGroupId === g.id;
            return (
              <div
                key={g.id}
                className={`tabgroup-pill${isActive ? " active" : ""}`}
                onClick={() => !isRenaming && setActiveGroup(g.id)}
                onDoubleClick={() => startGroupRename(g)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setGroupCtx({ x: e.clientX, y: e.clientY, group: g });
                }}
              >
                {g.color && (
                  <span
                    className="tabgroup-color-dot"
                    style={{ background: g.color }}
                  />
                )}
                {isRenaming ? (
                  <input
                    autoFocus
                    className="tabgroup-rename-input"
                    value={renameDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={commitGroupRename}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Enter") commitGroupRename();
                      else if (e.key === "Escape") setRenamingGroupId(null);
                    }}
                  />
                ) : (
                  <span>{g.name}</span>
                )}
              </div>
            );
          })}
          <button
            type="button"
            className="tabgroup-add-btn"
            title="新しいタブグループを追加"
            onClick={() => addTabGroup()}
          >
            <Plus size={14} />
          </button>
        </div>
      </header>

      {dropdown && (
        <ContextMenu
          x={dropdown.x}
          y={dropdown.y}
          items={getDropdownItems(dropdown.kind)}
          trigger={dropdown.trigger}
          onClose={() => setDropdown(null)}
        />
      )}

      {groupCtx && (
        <ContextMenu
          x={groupCtx.x}
          y={groupCtx.y}
          items={[
            {
              label: "名前の変更",
              onClick: () => startGroupRename(groupCtx.group),
            },
            {
              label: "グループを複製",
              onClick: () => duplicateTabGroup(groupCtx.group.id),
            },
            { type: "separator" },
            { type: "label", label: "カラータグ" },
            {
              type: "custom",
              render: (close) => (
                <div className="ctx-color-row">
                  {GROUP_COLORS.map((c) => {
                    const selected = (groupCtx.group.color || "") === c.id;
                    return (
                      <button
                        key={c.label}
                        type="button"
                        title={c.label}
                        className={`ctx-color-swatch${selected ? " selected" : ""}`}
                        style={{
                          background:
                            c.id ||
                            "repeating-linear-gradient(45deg, transparent, transparent 3px, var(--border-strong) 3px, var(--border-strong) 4px)",
                        }}
                        onClick={() => {
                          setTabGroupColor(groupCtx.group.id, c.id);
                          close();
                        }}
                      />
                    );
                  })}
                </div>
              ),
            },
            { type: "separator" },
            {
              label: "グループを削除",
              danger: true,
              disabled: tabGroups.length <= 1,
              onClick: () => deleteTabGroup(groupCtx.group.id),
            },
          ]}
          onClose={() => setGroupCtx(null)}
        />
      )}
    </>
  );
};
