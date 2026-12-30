import React, { useRef, useState } from "react";
import {
  Archive,
  Copy,
  Folder,
  History,
  Lock,
  LockOpen,
  Monitor,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import type { PaneState, TabState } from "../types";
import { useExplorerStore, visiblePaneCount } from "../store/explorerStore";
import { isPcPath, isZipVirtualPath } from "../utils";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";

interface TabBarProps {
  pane: PaneState;
}

export const TabBar: React.FC<TabBarProps> = ({ pane }) => {
  const layout = useExplorerStore((s) => s.layout);
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const shellTypes = useExplorerStore((s) => s.shellTypes);

  const setActiveTab = useExplorerStore((s) => s.setActiveTab);
  const openTab = useExplorerStore((s) => s.openTab);
  const duplicateTab = useExplorerStore((s) => s.duplicateTab);
  const closeTab = useExplorerStore((s) => s.closeTab);
  const closedTabs = useExplorerStore((s) => s.closedTabs);
  const reopenClosedTab = useExplorerStore((s) => s.reopenClosedTab);
  const clearClosedTabs = useExplorerStore((s) => s.clearClosedTabs);
  const reopenShortcut = useExplorerStore((s) => s.getShortcut("reopenTab"));
  const togglePinTab = useExplorerStore((s) => s.togglePinTab);
  const moveTabToPane = useExplorerStore((s) => s.moveTabToPane);
  const moveTabToGroup = useExplorerStore((s) => s.moveTabToGroup);
  const removeDuplicateTabsInPane = useExplorerStore(
    (s) => s.removeDuplicateTabsInPane
  );
  const duplicateCount = useExplorerStore((s) => s.countDuplicateTabsInPane(pane.id));
  const setInternalDrag = useExplorerStore((s) => s.setInternalDrag);
  const pushToast = useExplorerStore((s) => s.pushToast);

  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
    trigger?: HTMLElement;
  } | null>(null);

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const visiblePanes = activeGroup.panes.slice(0, visiblePaneCount(layout));
  const activeTab = pane.tabs.find((t) => t.id === pane.activeTabId);
  const folderIconUrl = shellTypes["__dir__"]?.smallIcon;

  const stripRef = useRef<HTMLDivElement>(null);
  const focusActiveTab = () => {
    // The strip shows the new state only after React has rendered it
    requestAnimationFrame(() =>
      stripRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
    );
  };

  const closeUnlessPinned = (tab: TabState) => {
    if (tab.pinned) pushToast("ロック中のタブは保護されています", "info");
    else closeTab(pane.id, tab.id);
  };

  const onTabKeyDown = (e: React.KeyboardEvent, tab: TabState, index: number) => {
    if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    const last = pane.tabs.length - 1;
    let next: number | null = null;
    switch (e.key) {
      case "ArrowRight":
        next = index === last ? 0 : index + 1;
        break;
      case "ArrowLeft":
        next = index === 0 ? last : index - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      case "Enter":
      case " ":
        next = index;
        break;
      case "Delete":
        closeUnlessPinned(tab);
        break;
      default:
        return;
    }
    // Keep the pane from treating these as commands for its file list
    e.preventDefault();
    e.stopPropagation();
    if (next !== null) setActiveTab(pane.id, pane.tabs[next].id);
    focusActiveTab();
  };

  const toggleClosedTabsMenu = (button: HTMLElement) => {
    if (ctxMenu?.trigger === button) {
      setCtxMenu(null);
      return;
    }
    const rect = button.getBoundingClientRect();
    setCtxMenu({
      x: rect.left,
      y: rect.bottom + 3,
      trigger: button,
      items: [
        { type: "label", label: "最近閉じたタブ" },
        ...closedTabs.map(({ tab }, i) => ({
          label: tab.title,
          title: isPcPath(tab.path) ? undefined : tab.path,
          icon: isPcPath(tab.path) ? <Monitor size={13} /> : <Folder size={13} />,
          shortcut: i === 0 ? reopenShortcut : undefined,
          onClick: () => reopenClosedTab(pane.id, tab.id),
        })),
        { type: "separator" },
        {
          label: "一覧を消去",
          icon: <Trash2 size={13} />,
          onClick: clearClosedTabs,
        },
      ],
    });
  };

  const openTabContextMenu = (e: React.MouseEvent, tab: TabState) => {
    e.preventDefault();
    e.stopPropagation();

    const otherPanes = visiblePanes.filter((p) => p.id !== pane.id);
    const otherGroups = tabGroups.filter((g) => g.id !== activeGroupId);

    const items: ContextMenuItem[] = [
      {
        label: tab.pinned ? "タブのロックを解除" : "タブをロック",
        icon: tab.pinned ? <LockOpen size={13} /> : <Lock size={13} />,
        onClick: () => togglePinTab(pane.id, tab.id),
      },
      {
        label: "タブを複製",
        icon: <Copy size={13} />,
        onClick: () => duplicateTab(pane.id, tab.id),
      },
      {
        label: "閉じたタブを復元",
        icon: <RotateCcw size={13} />,
        shortcut: reopenShortcut,
        disabled: closedTabs.length === 0,
        onClick: () => reopenClosedTab(pane.id),
      },
    ];

    if (otherPanes.length > 0) {
      items.push({ type: "separator" });
      for (const target of otherPanes) {
        const num = activeGroup.panes.findIndex((p) => p.id === target.id) + 1;
        items.push({
          label: `ペイン ${num} へ移動`,
          onClick: () => moveTabToPane(pane.id, tab.id, target.id),
        });
      }
    }

    if (otherGroups.length > 0) {
      items.push(
        { type: "separator" },
        { type: "label", label: "別タブグループへ移動" }
      );
      for (const g of otherGroups) {
        items.push({
          label: `${g.name} へ移動`,
          onClick: () => moveTabToGroup(pane.id, tab.id, g.id),
        });
      }
    }

    items.push(
      { type: "separator" },
      {
        label: `このペインの重複タブを閉じる${
          duplicateCount > 0 ? ` (${duplicateCount}件)` : ""
        }`,
        disabled: duplicateCount === 0,
        onClick: () => removeDuplicateTabsInPane(pane.id),
      },
      {
        label: "他のタブをすべて閉じる",
        disabled:
          pane.tabs.filter((t) => !t.pinned && t.id !== tab.id).length === 0,
        onClick: () => {
          for (const t of pane.tabs) {
            if (!t.pinned && t.id !== tab.id) {
              closeTab(pane.id, t.id);
            }
          }
        },
      },
      {
        label: "タブを閉じる",
        danger: true,
        disabled: tab.pinned || pane.tabs.length <= 1,
        onClick: () => closeTab(pane.id, tab.id),
      }
    );

    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  return (
    <>
      <div
        ref={stripRef}
        className="win-tabstrip"
        data-drop-tabstrip-pane-id={pane.id}
        role="tablist"
        aria-label="タブバー"
      >
        <div className="win-tabstrip-scroll">
          {pane.tabs.map((tab, index) => {
            const isActive = tab.id === pane.activeTabId;
            const isPc = isPcPath(tab.path);
            const isZip = isZipVirtualPath(tab.path);
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                onKeyDown={(e) => onTabKeyDown(e, tab, index)}
                data-drop-tab-id={tab.id}
                data-drop-tab-pane-id={pane.id}
                className={`win-tab${isActive ? " active" : ""}${
                  tab.pinned ? " pinned" : ""
                }`}
                title={`${isPc ? "PC" : tab.path}\n（ダブルクリック: ロック切替 / ホイールクリック: 閉じる）${
                  tab.pinned
                    ? "\n[ロック中: 閉じ保護・別フォルダーは新規タブで開きます]"
                    : ""
                }`}
                onPointerDown={(e) => {
                  if (e.button === 0) {
                    setInternalDrag({
                      kind: "tab",
                      paneId: pane.id,
                      tabId: tab.id,
                      title: tab.title,
                      startX: e.clientX,
                      startY: e.clientY,
                      curX: e.clientX,
                      curY: e.clientY,
                      active: false,
                    });
                  }
                }}
                onClick={() => setActiveTab(pane.id, tab.id)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  togglePinTab(pane.id, tab.id);
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  // A clicked tab must not take the keyboard: the next Delete would close it
                  if (e.button === 0) (document.activeElement as HTMLElement | null)?.blur();
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    closeUnlessPinned(tab);
                  }
                }}
                onContextMenu={(e) => openTabContextMenu(e, tab)}
              >
                {tab.pinned && (
                  <Lock
                    size={10.5}
                    color="#d93025"
                    strokeWidth={2.2}
                    style={{ flexShrink: 0 }}
                  />
                )}
                {isPc ? (
                  <Monitor size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
                ) : isZip ? (
                  <Archive size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
                ) : folderIconUrl ? (
                  <img
                    src={folderIconUrl}
                    alt=""
                    className="win-tab-icon"
                    draggable={false}
                  />
                ) : (
                  <Folder size={13} color="#e5a93c" style={{ flexShrink: 0 }} />
                )}

                <span className="win-tab-title">{tab.title}</span>
              </div>
            );
          })}

          <button
            type="button"
            className="win-tab-add"
            title="新しいタブを開く (Ctrl+T)"
            aria-label="新しいタブを開く"
            onClick={() =>
              openTab(pane.id, activeTab?.path || "C:\\", { activate: true })
            }
          >
            <Plus size={14} strokeWidth={1.85} />
          </button>
          <button
            type="button"
            className="win-tab-add"
            title="最近閉じたタブ"
            aria-label="最近閉じたタブ"
            aria-haspopup="menu"
            disabled={closedTabs.length === 0}
            onClick={(e) => toggleClosedTabsMenu(e.currentTarget)}
          >
            <History size={13} strokeWidth={1.85} />
          </button>
        </div>
      </div>

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={ctxMenu.items}
          trigger={ctxMenu.trigger}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </>
  );
};
