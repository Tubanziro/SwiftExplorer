import React, { useMemo, useState } from "react";
import { Copy, Folder, Pin, PinOff, Plus } from "lucide-react";
import type { PaneState, TabState } from "../types";
import { useExplorerStore, visiblePaneCount } from "../store/explorerStore";
import { normalizePathKey } from "../utils";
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
  const togglePinTab = useExplorerStore((s) => s.togglePinTab);
  const moveTabToPane = useExplorerStore((s) => s.moveTabToPane);
  const moveTabToGroup = useExplorerStore((s) => s.moveTabToGroup);
  const reorderTab = useExplorerStore((s) => s.reorderTab);
  const removeDuplicateTabsInPane = useExplorerStore(
    (s) => s.removeDuplicateTabsInPane
  );
  const pushToast = useExplorerStore((s) => s.pushToast);

  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const visiblePanes = activeGroup.panes.slice(0, visiblePaneCount(layout));
  const activeTab = pane.tabs.find((t) => t.id === pane.activeTabId);
  const folderIconUrl = shellTypes["__dir__"]?.smallIcon;

  const { duplicateTabIds, duplicateCount } = useMemo(() => {
    const seen = new Set<string>();
    const dupIds = new Set<string>();
    for (const t of pane.tabs) {
      if (t.pinned) seen.add(normalizePathKey(t.path));
    }
    for (const t of pane.tabs) {
      if (t.pinned) continue;
      const k = normalizePathKey(t.path);
      if (seen.has(k)) dupIds.add(t.id);
      else seen.add(k);
    }
    return { duplicateTabIds: dupIds, duplicateCount: dupIds.size };
  }, [pane.tabs]);

  const openTabContextMenu = (e: React.MouseEvent, tab: TabState) => {
    e.preventDefault();
    e.stopPropagation();

    const otherPanes = visiblePanes.filter((p) => p.id !== pane.id);
    const otherGroups = tabGroups.filter((g) => g.id !== activeGroupId);

    const items: ContextMenuItem[] = [
      {
        label: tab.pinned ? "ピン止めを解除" : "タブをピン止め",
        icon: tab.pinned ? <PinOff size={13} /> : <Pin size={13} />,
        onClick: () => togglePinTab(pane.id, tab.id),
      },
      {
        label: "タブを複製",
        icon: <Copy size={13} />,
        onClick: () => duplicateTab(pane.id, tab.id),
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

  const handleTabDragStart = (e: React.DragEvent, tab: TabState) => {
    e.dataTransfer.setData(
      "application/x-swiftexplorer-tab",
      JSON.stringify({ paneId: pane.id, tabId: tab.id })
    );
    e.dataTransfer.effectAllowed = "move";
  };

  const handleTabDrop = (e: React.DragEvent, targetTab?: TabState) => {
    const raw = e.dataTransfer.getData("application/x-swiftexplorer-tab");
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      const { paneId: fromPaneId, tabId } = JSON.parse(raw) as {
        paneId: string;
        tabId: string;
      };
      if (fromPaneId === pane.id) {
        if (targetTab) reorderTab(pane.id, tabId, targetTab.id);
      } else {
        moveTabToPane(fromPaneId, tabId, pane.id);
      }
    } catch {
      // ignore
    }
  };

  return (
    <>
      <div
        className="win-tabstrip"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("application/x-swiftexplorer-tab")) {
            e.preventDefault();
          }
        }}
        onDrop={(e) => handleTabDrop(e)}
      >
        <div className="win-tabstrip-scroll">
          {pane.tabs.map((tab) => {
            const isActive = tab.id === pane.activeTabId;
            const isDup = duplicateTabIds.has(tab.id);
            return (
              <div
                key={tab.id}
                draggable
                onDragStart={(e) => handleTabDragStart(e, tab)}
                onDragOver={(e) => {
                  if (
                    e.dataTransfer.types.includes(
                      "application/x-swiftexplorer-tab"
                    )
                  ) {
                    e.preventDefault();
                  }
                }}
                onDrop={(e) => handleTabDrop(e, tab)}
                className={`win-tab${isActive ? " active" : ""}${
                  tab.pinned ? " pinned" : ""
                }`}
                title={`${tab.path}\n（ダブルクリック: ピン止め切替 / ホイールクリック: 閉じる）${
                  tab.pinned ? " [ピン止め]" : ""
                }${isDup ? " [重複タブ]" : ""}`}
                onClick={() => setActiveTab(pane.id, tab.id)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  togglePinTab(pane.id, tab.id);
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                  }
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    if (tab.pinned) {
                      pushToast("ピン止めタブは保護されています", "info");
                    } else {
                      closeTab(pane.id, tab.id);
                    }
                  }
                }}
                onContextMenu={(e) => openTabContextMenu(e, tab)}
              >
                {tab.pinned && (
                  <Pin
                    size={12}
                    color="#d93025"
                    fill="#d93025"
                    style={{ flexShrink: 0 }}
                  />
                )}
                {folderIconUrl ? (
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
            onClick={() =>
              openTab(pane.id, activeTab?.path || "C:\\", { activate: true })
            }
          >
            <Plus size={14} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={ctxMenu.items}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </>
  );
};
