import React, { useState } from "react";
import {
  ArrowDownUp,
  Check,
  ChevronDown,
  ClipboardCopy,
  ClipboardPaste,
  ExternalLink,
  Eye,
  LayoutList,
  MoreHorizontal,
  MousePointerClick,
  PanelLeft,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import { useExplorerStore } from "../store/explorerStore";
import { api } from "../api";
import type { SortField, TabGroupWorkspace } from "../types";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";

type DropdownKind = "sort" | "view" | "more";

export const CommandBar: React.FC = () => {
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const showTreePane = useExplorerStore((s) => s.showTreePane);
  const showHidden = useExplorerStore((s) => s.showHidden);
  const showFolderSizes = useExplorerStore((s) => s.showFolderSizes);
  const clipboard = useExplorerStore((s) => s.clipboard);
  const paneSelections = useExplorerStore((s) => s.paneSelections);

  const toggleTreePane = useExplorerStore((s) => s.toggleTreePane);
  const toggleHidden = useExplorerStore((s) => s.toggleHidden);
  const toggleFolderSizes = useExplorerStore((s) => s.toggleFolderSizes);
  const setTabViewMode = useExplorerStore((s) => s.setTabViewMode);
  const setTabSort = useExplorerStore((s) => s.setTabSort);
  const setSettingsOpen = useExplorerStore((s) => s.setSettingsOpen);
  const triggerPaneRefresh = useExplorerStore((s) => s.triggerPaneRefresh);
  const dispatchPaneCommand = useExplorerStore((s) => s.dispatchPaneCommand);
  const togglePinTab = useExplorerStore((s) => s.togglePinTab);
  const reopenClosedTab = useExplorerStore((s) => s.reopenClosedTab);
  const removeDuplicateTabsAll = useExplorerStore((s) => s.removeDuplicateTabsAll);
  const setActiveGroup = useExplorerStore((s) => s.setActiveGroup);
  const addTabGroup = useExplorerStore((s) => s.addTabGroup);
  const renameTabGroup = useExplorerStore((s) => s.renameTabGroup);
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

  const [dropdown, setDropdown] = useState<{
    kind: DropdownKind;
    x: number;
    y: number;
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
    setDropdown({ kind, x: rect.left, y: rect.bottom + 2 });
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
        { type: "label", label: "表示オプション" },
        {
          label: "ナビゲーション ウィンドウ",
          icon: checkIcon(showTreePane),
          onClick: toggleTreePane,
        },
        {
          label: "フォルダーサイズを表示",
          icon: checkIcon(showFolderSizes),
          onClick: toggleFolderSizes,
        },
        {
          label: "隠しファイルを表示",
          icon: checkIcon(showHidden),
          onClick: toggleHidden,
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
        label: "マウスジェスチャ ＆ ショートカット設定...",
        icon: <MousePointerClick size={13} />,
        onClick: () => setSettingsOpen(true),
      },
      { type: "separator" },
      {
        label: activeTab.pinned
          ? "アクティブタブのピン止めを解除"
          : "アクティブタブをピン止め",
        icon: <Pin size={13} />,
        onClick: () => togglePinTab(activePane.id, activeTab.id),
      },
      {
        label: "閉じたタブを復元",
        icon: <RotateCcw size={13} />,
        shortcut: "Ctrl+Shift+T",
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
        {/* Navigation Pane Toggle */}
        <button
          type="button"
          className={`cmd-btn icon-only${showTreePane ? " checked" : ""}`}
          title="ナビゲーション ウィンドウの表示切替"
          onClick={toggleTreePane}
        >
          <PanelLeft size={16} strokeWidth={1.6} />
        </button>

        <div className="cmd-divider" />

        {/* Standard Explorer Edit Actions (No New-file clutter) */}
        <button
          type="button"
          className="cmd-btn icon-only"
          title="切り取り (Ctrl+X)"
          disabled={selCount === 0}
          onClick={() => dispatchPaneCommand("cut")}
        >
          <Scissors size={15} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="cmd-btn icon-only"
          title="コピー (Ctrl+C)"
          disabled={selCount === 0}
          onClick={() => dispatchPaneCommand("copy")}
        >
          <ClipboardCopy size={15} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="cmd-btn icon-only"
          title="貼り付け (Ctrl+V)"
          disabled={!clipboard || clipboard.paths.length === 0}
          onClick={() => dispatchPaneCommand("paste")}
        >
          <ClipboardPaste size={15} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="cmd-btn icon-only"
          title="名前の変更 (F2)"
          disabled={selCount !== 1}
          onClick={() => dispatchPaneCommand("rename")}
        >
          <Pencil size={15} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="cmd-btn icon-only"
          title="削除 (Delete)"
          disabled={selCount === 0}
          onClick={() => dispatchPaneCommand("delete")}
        >
          <Trash2 size={15} strokeWidth={1.6} />
        </button>

        <div className="cmd-divider" />

        {/* Clean Explorer-style Dropdown Menus: Sort / View / More */}
        <button
          type="button"
          className={`cmd-btn${dropdown?.kind === "sort" ? " open" : ""}`}
          onClick={(e) => openDropdown("sort", e.currentTarget)}
        >
          <ArrowDownUp size={14} strokeWidth={1.6} />
          <span>並べ替え</span>
          <ChevronDown size={12} />
        </button>

        <button
          type="button"
          className={`cmd-btn${dropdown?.kind === "view" ? " open" : ""}`}
          onClick={(e) => openDropdown("view", e.currentTarget)}
        >
          <LayoutList size={14} strokeWidth={1.6} />
          <span>表示</span>
          <ChevronDown size={12} />
        </button>

        <button
          type="button"
          className={`cmd-btn icon-only${dropdown?.kind === "more" ? " open" : ""}`}
          title="その他のツール・マウスジェスチャ設定"
          onClick={(e) => openDropdown("more", e.currentTarget)}
        >
          <MoreHorizontal size={16} strokeWidth={1.7} />
        </button>

        <div className="cmd-spacer" />

        {/* Right: Tablacus-style Tab Groups (Default: Group1 + '+') */}
        <div className="tabgroup-bar" title="タブグループ（右クリックで名前変更・削除）">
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
                {isRenaming ? (
                  <input
                    autoFocus
                    className="tabgroup-rename-input"
                    value={renameDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={commitGroupRename}
                    onKeyDown={(e) => {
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
