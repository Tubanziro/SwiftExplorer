import React, { useEffect, useRef, useState } from "react";
import { Check, Plus } from "lucide-react";
import { useExplorerStore } from "../store/explorerStore";
import { api } from "../api";
import type { QuickAccessItem, TabGroupWorkspace } from "../types";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";

type MenuKey = "file" | "edit" | "view" | "favorites" | "tools" | "help";

interface MenuBarProps {
  quickItems: QuickAccessItem[];
}

export const MenuBar: React.FC<MenuBarProps> = ({ quickItems }) => {
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const favorites = useExplorerStore((s) => s.favorites);
  const showHidden = useExplorerStore((s) => s.showHidden);
  const showFolderSizes = useExplorerStore((s) => s.showFolderSizes);
  const showTreePane = useExplorerStore((s) => s.showTreePane);
  const clipboard = useExplorerStore((s) => s.clipboard);
  const paneSelections = useExplorerStore((s) => s.paneSelections);

  const setActiveGroup = useExplorerStore((s) => s.setActiveGroup);
  const addTabGroup = useExplorerStore((s) => s.addTabGroup);
  const renameTabGroup = useExplorerStore((s) => s.renameTabGroup);
  const duplicateTabGroup = useExplorerStore((s) => s.duplicateTabGroup);
  const deleteTabGroup = useExplorerStore((s) => s.deleteTabGroup);
  const addFavorite = useExplorerStore((s) => s.addFavorite);
  const removeFavorite = useExplorerStore((s) => s.removeFavorite);
  const openTab = useExplorerStore((s) => s.openTab);
  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const togglePinTab = useExplorerStore((s) => s.togglePinTab);
  const reopenClosedTab = useExplorerStore((s) => s.reopenClosedTab);
  const removeDuplicateTabsAll = useExplorerStore((s) => s.removeDuplicateTabsAll);
  const toggleHidden = useExplorerStore((s) => s.toggleHidden);
  const toggleFolderSizes = useExplorerStore((s) => s.toggleFolderSizes);
  const toggleTreePane = useExplorerStore((s) => s.toggleTreePane);
  const setTabViewMode = useExplorerStore((s) => s.setTabViewMode);
  const setSettingsOpen = useExplorerStore((s) => s.setSettingsOpen);
  const triggerPaneRefresh = useExplorerStore((s) => s.triggerPaneRefresh);
  const dispatchPaneCommand = useExplorerStore((s) => s.dispatchPaneCommand);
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

  const [openMenu, setOpenMenu] = useState<{
    key: MenuKey;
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
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openDropdown = (key: MenuKey, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setOpenMenu({ key, x: rect.left, y: rect.bottom });
  };

  const checkMark = (checked: boolean) => (
    <span className="ctx-check">{checked ? <Check size={12} /> : null}</span>
  );

  const getMenuItems = (key: MenuKey): ContextMenuItem[] => {
    switch (key) {
      case "file":
        return [
          {
            label: "新しいタブ",
            shortcut: "Ctrl+T",
            onClick: () => openTab(activePane.id, activeTab.path),
          },
          { type: "separator" },
          {
            label: "新規フォルダー",
            onClick: () => dispatchPaneCommand("newFolder"),
          },
          {
            label: "新規ファイル",
            onClick: () => dispatchPaneCommand("newFile"),
          },
          { type: "separator" },
          {
            label: "選択項目を開く",
            shortcut: "Enter",
            disabled: selCount === 0,
            onClick: () => dispatchPaneCommand("openSelected"),
          },
          {
            label: "Windows エクスプローラーで開く",
            onClick: () => dispatchPaneCommand("openExplorer"),
          },
          {
            label: "ターミナルで開く",
            onClick: () => dispatchPaneCommand("openTerminal"),
          },
          { type: "separator" },
          {
            label: "プロパティ",
            onClick: () => dispatchPaneCommand("properties"),
          },
        ];

      case "edit":
        return [
          {
            label: "切り取り",
            shortcut: "Ctrl+X",
            disabled: selCount === 0,
            onClick: () => dispatchPaneCommand("cut"),
          },
          {
            label: "コピー",
            shortcut: "Ctrl+C",
            disabled: selCount === 0,
            onClick: () => dispatchPaneCommand("copy"),
          },
          {
            label: "貼り付け",
            shortcut: "Ctrl+V",
            disabled: !clipboard || clipboard.paths.length === 0,
            onClick: () => dispatchPaneCommand("paste"),
          },
          { type: "separator" },
          {
            label: "名前の変更",
            shortcut: "F2",
            disabled: selCount !== 1,
            onClick: () => dispatchPaneCommand("rename"),
          },
          {
            label: "ゴミ箱へ移動",
            shortcut: "Delete",
            disabled: selCount === 0,
            danger: true,
            onClick: () => dispatchPaneCommand("delete"),
          },
          {
            label: "完全に削除",
            shortcut: "Shift+Del",
            disabled: selCount === 0,
            danger: true,
            onClick: () => dispatchPaneCommand("deletePermanent"),
          },
          { type: "separator" },
          {
            label: "すべて選択",
            shortcut: "Ctrl+A",
            onClick: () => dispatchPaneCommand("selectAll"),
          },
        ];

      case "view":
        return [
          {
            label: "フォルダー ツリーを表示",
            icon: checkMark(showTreePane),
            onClick: toggleTreePane,
          },
          { type: "separator" },
          {
            label: "詳細",
            icon: checkMark(activeTab.viewMode === "details"),
            onClick: () => setTabViewMode(activePane.id, "details"),
          },
          {
            label: "中アイコン",
            icon: checkMark(activeTab.viewMode === "medium"),
            onClick: () => setTabViewMode(activePane.id, "medium"),
          },
          {
            label: "大アイコン",
            icon: checkMark(activeTab.viewMode === "large"),
            onClick: () => setTabViewMode(activePane.id, "large"),
          },
          { type: "separator" },
          {
            label: "隠しファイルを表示",
            icon: checkMark(showHidden),
            onClick: toggleHidden,
          },
          {
            label: "フォルダーサイズを表示",
            icon: checkMark(showFolderSizes),
            onClick: toggleFolderSizes,
          },
          {
            label: "フォルダーサイズを再計算",
            disabled: !showFolderSizes,
            onClick: async () => {
              await api.invalidateFolderSizes([]);
              triggerPaneRefresh();
              pushToast("フォルダーサイズを再計算しています...", "info");
            },
          },
          { type: "separator" },
          {
            label: "最新の情報に更新",
            shortcut: "F5",
            onClick: () => triggerPaneRefresh(activePane.id),
          },
        ];

      case "favorites": {
        const items: ContextMenuItem[] = [
          {
            label: `現在のフォルダーを追加 (${activeTab.title})`,
            onClick: () => addFavorite(activeTab.title, activeTab.path),
          },
        ];
        if (favorites.length > 0) {
          items.push({ type: "separator" }, { type: "label", label: "登録済みお気に入り" });
          for (const fav of favorites) {
            items.push({
              label: fav.name,
              onClick: () => navigateTab(activePane.id, fav.path),
            });
          }
          items.push({
            label: "最後のお気に入りを削除",
            danger: true,
            onClick: () => removeFavorite(favorites[favorites.length - 1].id),
          });
        }
        if (quickItems.length > 0) {
          items.push({ type: "separator" }, { type: "label", label: "クイック アクセス" });
          for (const qa of quickItems) {
            items.push({
              label: qa.name,
              onClick: () => navigateTab(activePane.id, qa.path),
            });
          }
        }
        return items;
      }

      case "tools":
        return [
          {
            label: "重複タブを一括削除",
            onClick: () => removeDuplicateTabsAll(),
          },
          {
            label: activeTab.pinned ? "アクティブタブのピン止めを解除" : "アクティブタブをピン止め",
            onClick: () => togglePinTab(activePane.id, activeTab.id),
          },
          {
            label: "閉じたタブを復元",
            shortcut: "Ctrl+Shift+T",
            onClick: () => reopenClosedTab(activePane.id),
          },
          { type: "separator" },
          {
            label: "新しいタブグループを作成",
            onClick: () => addTabGroup(),
          },
          { type: "separator" },
          {
            label: "マウスジェスチャ設定...",
            onClick: () => setSettingsOpen(true),
          },
        ];

      case "help":
        return [
          {
            label: "ショートカット ＆ マウスジェスチャ一覧...",
            onClick: () => setSettingsOpen(true),
          },
        ];
    }
  };

  const menuDefs: { key: MenuKey; label: string }[] = [
    { key: "file", label: "ファイル(F)" },
    { key: "edit", label: "編集(E)" },
    { key: "view", label: "表示(V)" },
    { key: "favorites", label: "お気に入り(A)" },
    { key: "tools", label: "ツール(T)" },
    { key: "help", label: "ヘルプ(H)" },
  ];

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
      <div ref={barRef} className="menubar-row">
        {/* Left: Classic Pull-Down Menu Bar */}
        <div className="menubar-menus">
          {menuDefs.map((m) => (
            <button
              key={m.key}
              type="button"
              className={`menubar-trigger${openMenu?.key === m.key ? " open" : ""}`}
              onMouseDown={(e) => {
                e.stopPropagation();
                if (openMenu?.key === m.key) {
                  setOpenMenu(null);
                } else {
                  openDropdown(m.key, e.currentTarget);
                }
              }}
              onMouseEnter={(e) => {
                if (openMenu && openMenu.key !== m.key) {
                  openDropdown(m.key, e.currentTarget);
                }
              }}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* Right: Tablacus-style Tab Groups (Group1 | Group2 | Group3 | +) */}
        <div className="tabgroup-strip">
          {tabGroups.map((g) => {
            const isActive = g.id === activeGroupId;
            const isRenaming = renamingGroupId === g.id;
            return (
              <div
                key={g.id}
                className={`tabgroup-tab${isActive ? " active" : ""}`}
                title={`${g.name}（右クリックで名前変更・削除）`}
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
            className="tabgroup-add"
            title="新しいタブグループを追加"
            onClick={() => addTabGroup()}
          >
            <Plus size={12} />
          </button>
        </div>
      </div>

      {openMenu && (
        <ContextMenu
          x={openMenu.x}
          y={openMenu.y}
          items={getMenuItems(openMenu.key)}
          onClose={() => setOpenMenu(null)}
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
