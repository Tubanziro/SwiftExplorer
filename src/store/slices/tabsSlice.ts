import {
  stepPaneTabs,
  type PaneTabsState,
} from "../../models/paneTabs";
import { stepTabHistory } from "../../models/tabHistory";
import type {
  ClosedTabRecord,
  SortDirection,
  TabState,
} from "../../types";
import { getTabTitle, normalizePathKey, uid } from "../../utils";
import {
  addClosedTabs,
  addRecentPath,
  createTab,
  planDedupVisiblePanes,
  sortTabsPinnedFirst,
  updateActiveGroup,
  visiblePaneCount,
} from "../sessionHelpers";
import type { ExplorerSlice, ExplorerStore } from "./types";

type TabsSliceKeys =
  | "openTab"
  | "duplicateTab"
  | "closeTab"
  | "reopenClosedTab"
  | "clearClosedTabs"
  | "moveNavigationToNewTab"
  | "setActiveTab"
  | "switchTabRelative"
  | "togglePinTab"
  | "moveTabToPane"
  | "reorderTab"
  | "countDuplicateTabsInPane"
  | "countDuplicateTabsAll"
  | "removeDuplicateTabsInPane"
  | "removeDuplicateTabsAll"
  | "navigateTab"
  | "goBack"
  | "goForward"
  | "jumpHistory"
  | "setTabSort"
  | "setTabViewMode"
  | "setTabGroupBy"
  | "setTabFilter"
  | "setTabRecursiveSearch";

export const createTabsSlice: ExplorerSlice<Pick<ExplorerStore, TabsSliceKeys>> = (
  set,
  get
) => ({
  // === Tabs (delegated to verified paneTabs state machine) ===
  openTab: (paneId, path, opts) => {
    const activate = opts?.activate ?? true;
    set((s) => ({
      recentPaths: addRecentPath(s.recentPaths, path),
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        activePaneId: paneId,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          const tab = createTab(path);
          const modelState: PaneTabsState<TabState> = {
            tabs: pane.tabs,
            activeTabId: pane.activeTabId,
            closedPaths: [],
            maxClosed: 30,
          };
          const stepped = stepPaneTabs(modelState, {
            type: "Open",
            tab,
            activate,
          });
          return {
            ...pane,
            tabs: sortTabsPinnedFirst([...stepped.state.tabs]),
            activeTabId: stepped.state.activeTabId,
          };
        }),
      })),
    }));
  },

  duplicateTab: (paneId, tabId, targetPaneId) => {
    const destPaneId = targetPaneId ?? paneId;
    const srcPane = get().getActiveGroup().panes.find((p) => p.id === paneId);
    const srcTab = srcPane?.tabs.find((t) => t.id === tabId);
    if (!srcTab) return;
    get().openTab(destPaneId, srcTab.path, { activate: true });
  },

  closeTab: (paneId, tabId, forcePinned = false) => {
    set((s) => {
      let closedRec: ClosedTabRecord | null = null;
      const tabGroups = updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          const target = pane.tabs.find((t) => t.id === tabId);
          const modelState: PaneTabsState<TabState> = {
            tabs: pane.tabs,
            activeTabId: pane.activeTabId,
            closedPaths: [],
            maxClosed: 30,
          };
          const stepped = stepPaneTabs(modelState, {
            type: "Close",
            tabId,
            forcePinned,
          });
          if (stepped.outcome !== "Closed" || !target) return pane;
          closedRec = { paneId, tab: target };
          return {
            ...pane,
            tabs: [...stepped.state.tabs],
            activeTabId: stepped.state.activeTabId,
          };
        }),
      }));
      return {
        tabGroups,
        closedTabs: closedRec ? addClosedTabs(s.closedTabs, [closedRec]) : s.closedTabs,
      };
    });
  },

  reopenClosedTab: (paneId, closedTabId) => {
    const s = get();
    const record = closedTabId
      ? s.closedTabs.find((r) => r.tab.id === closedTabId)
      : s.closedTabs[0];
    if (!record) {
      s.pushToast("復元できるタブがありません", "info");
      return;
    }
    const group = s.getActiveGroup();
    const wanted = paneId ?? record.paneId;
    const isVisible = group.panes
      .slice(0, visiblePaneCount(s.layout))
      .some((p) => p.id === wanted);
    const targetPane = isVisible ? wanted : group.activePaneId;
    // History, sorting and view come back with it; a filter would only hide files
    const tab: TabState = {
      ...record.tab,
      id: uid("tab"),
      filterQuery: "",
      recursiveSearch: false,
    };
    set({
      closedTabs: s.closedTabs.filter((r) => r !== record),
      recentPaths: addRecentPath(s.recentPaths, tab.path),
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        activePaneId: targetPane,
        panes: g.panes.map((p) =>
          p.id === targetPane
            ? { ...p, tabs: sortTabsPinnedFirst([...p.tabs, tab]), activeTabId: tab.id }
            : p
        ),
      })),
    });
  },

  clearClosedTabs: () => set({ closedTabs: [] }),

  moveNavigationToNewTab: (paneId, before, path) => {
    const pane = get().getActiveGroup().panes.find((p) => p.id === paneId);
    // A locked tab does not navigate: the folder is in a new tab already
    if (pane?.activeTabId !== before.id) return;
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((p) =>
          p.id === paneId
            ? { ...p, tabs: p.tabs.map((t) => (t.id === before.id ? before : t)) }
            : p
        ),
      })),
    }));
    get().openTab(paneId, path, { activate: true });
  },

  setActiveTab: (paneId, tabId) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        activePaneId: paneId,
        panes: g.panes.map((pane) =>
          pane.id === paneId ? { ...pane, activeTabId: tabId } : pane
        ),
      })),
    }));
  },

  switchTabRelative: (paneId, delta) => {
    const pane = get().getActiveGroup().panes.find((p) => p.id === paneId);
    if (!pane) return;
    const stepped = stepPaneTabs(
      {
        tabs: pane.tabs,
        activeTabId: pane.activeTabId,
        closedPaths: [],
        maxClosed: 30,
      },
      { type: "SwitchRelative", delta }
    );
    if (stepped.outcome === "Switched") {
      get().setActiveTab(paneId, stepped.state.activeTabId);
    }
  },

  togglePinTab: (paneId, tabId) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          const stepped = stepPaneTabs(
            {
              tabs: pane.tabs,
              activeTabId: pane.activeTabId,
              closedPaths: [],
              maxClosed: 30,
            },
            { type: "TogglePin", tabId }
          );
          if (stepped.outcome === "Noop") return pane;
          return {
            ...pane,
            tabs: sortTabsPinnedFirst([...stepped.state.tabs]),
          };
        }),
      })),
    }));
  },

  moveTabToPane: (fromPaneId, tabId, toPaneId) => {
    if (fromPaneId === toPaneId) return;
    const activeGroup = get().getActiveGroup();
    const srcPane = activeGroup.panes.find((p) => p.id === fromPaneId);
    const srcTab = srcPane?.tabs.find((t) => t.id === tabId);
    if (!srcPane || !srcTab) return;

    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        activePaneId: toPaneId,
        panes: g.panes.map((pane) => {
          if (pane.id === fromPaneId) {
            if (pane.tabs.length <= 1) return pane;
            const remaining = pane.tabs.filter((t) => t.id !== tabId);
            const activeTabId =
              pane.activeTabId === tabId ? remaining[0].id : pane.activeTabId;
            return { ...pane, tabs: remaining, activeTabId };
          }
          if (pane.id === toPaneId) {
            const cloned =
              srcPane.tabs.length <= 1 ? { ...srcTab, id: uid("tab") } : srcTab;
            return {
              ...pane,
              tabs: sortTabsPinnedFirst([...pane.tabs, cloned]),
              activeTabId: cloned.id,
            };
          }
          return pane;
        }),
      })),
    }));
  },

  reorderTab: (paneId, dragTabId, targetTabId) => {
    if (dragTabId === targetTabId) return;
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          const fromIdx = pane.tabs.findIndex((t) => t.id === dragTabId);
          const toIdx = pane.tabs.findIndex((t) => t.id === targetTabId);
          if (fromIdx === -1 || toIdx === -1) return pane;
          const nextTabs = [...pane.tabs];
          const [moved] = nextTabs.splice(fromIdx, 1);
          nextTabs.splice(toIdx, 0, moved);
          return { ...pane, tabs: sortTabsPinnedFirst(nextTabs) };
        }),
      })),
    }));
  },

  // === Duplicate Tab Removal ===
  countDuplicateTabsInPane: (paneId) => {
    const pane = get().getActiveGroup().panes.find((p) => p.id === paneId);
    if (!pane) return 0;
    return stepPaneTabs(
      {
        tabs: pane.tabs,
        activeTabId: pane.activeTabId,
        closedPaths: [],
        maxClosed: 30,
      },
      { type: "Dedup", normalizeKey: normalizePathKey }
    ).removedCount;
  },

  countDuplicateTabsAll: () => {
    const s = get();
    return planDedupVisiblePanes(s.getActiveGroup(), s.layout).removedCount;
  },

  removeDuplicateTabsInPane: (paneId) => {
    let removedCount = 0;
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          const stepped = stepPaneTabs(
            {
              tabs: pane.tabs,
              activeTabId: pane.activeTabId,
              closedPaths: [],
              maxClosed: 30,
            },
            { type: "Dedup", normalizeKey: normalizePathKey }
          );
          removedCount = stepped.removedCount;
          if (removedCount === 0) return pane;
          return {
            ...pane,
            tabs: [...stepped.state.tabs],
            activeTabId: stepped.state.activeTabId,
          };
        }),
      })),
    }));
    if (removedCount > 0) {
      get().pushToast(`重複タブを ${removedCount} 件閉じました`, "success");
    } else {
      get().pushToast("重複しているタブはありません", "info");
    }
    return removedCount;
  },

  removeDuplicateTabsAll: () => {
    const { layout, getActiveGroup } = get();
    const { keep, removedCount } = planDedupVisiblePanes(getActiveGroup(), layout);
    if (removedCount > 0) {
      set((s) => ({
        tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
          ...g,
          panes: g.panes.map((pane) => {
            const ids = keep.get(pane.id);
            if (!ids) return pane;
            const kept = pane.tabs.filter((t) => ids.has(t.id));
            const activeTabId = ids.has(pane.activeTabId)
              ? pane.activeTabId
              : kept[0].id;
            return { ...pane, tabs: kept, activeTabId };
          }),
        })),
      }));
    }

    if (removedCount > 0) {
      get().pushToast(`重複タブを ${removedCount} 件閉じました`, "success");
    } else {
      get().pushToast("重複しているタブはありません", "info");
    }
    return removedCount;
  },

  // === Navigation (delegated to verified tabHistory state machine; pinned tabs stay locked) ===
  navigateTab: (paneId, path, tabId) => {
    const clean = path.trim();
    if (!clean) return;
    const norm = normalizePathKey(clean);

    const activeGroup = get().getActiveGroup();
    const pane = activeGroup.panes.find((p) => p.id === paneId);
    const targetId = tabId ?? pane?.activeTabId;
    const targetTab = pane?.tabs.find((t) => t.id === targetId);
    if (targetTab && targetTab.pinned && normalizePathKey(targetTab.path) !== norm) {
      get().openTab(paneId, clean, { activate: true });
      return;
    }

    set((s) => ({
      recentPaths: addRecentPath(s.recentPaths, clean),
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        activePaneId: paneId,
        panes: g.panes.map((p) => {
          if (p.id !== paneId) return p;
          const tId = tabId ?? p.activeTabId;
          return {
            ...p,
            tabs: p.tabs.map((t) => {
              if (t.id !== tId) return t;
              const stepped = stepTabHistory(
                { history: t.history, index: t.historyIndex, maxLen: 50 },
                { type: "Navigate", path: clean },
                normalizePathKey
              );
              if (!stepped.changed) {
                return { ...t, filterQuery: "", recursiveSearch: false };
              }
              const nextPath = stepped.state.history[stepped.state.index];
              return {
                ...t,
                path: nextPath,
                title: getTabTitle(nextPath),
                history: [...stepped.state.history],
                historyIndex: stepped.state.index,
                filterQuery: "",
                recursiveSearch: false,
              };
            }),
          };
        }),
      })),
    }));
  },

  goBack: (paneId) => {
    const pane = get().getActiveGroup().panes.find((p) => p.id === paneId);
    const active = pane?.tabs.find((t) => t.id === pane.activeTabId);
    if (!active) return;
    const stepped = stepTabHistory(
      { history: active.history, index: active.historyIndex, maxLen: 50 },
      { type: "Back" },
      normalizePathKey
    );
    if (!stepped.changed) return;
    const nextPath = stepped.state.history[stepped.state.index];
    if (active.pinned) {
      if (nextPath) get().openTab(paneId, nextPath, { activate: true });
      return;
    }
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((p) => {
          if (p.id !== paneId) return p;
          return {
            ...p,
            tabs: p.tabs.map((t) =>
              t.id === p.activeTabId
                ? {
                    ...t,
                    path: nextPath,
                    title: getTabTitle(nextPath),
                    historyIndex: stepped.state.index,
                    filterQuery: "",
                    recursiveSearch: false,
                  }
                : t
            ),
          };
        }),
      })),
    }));
  },

  goForward: (paneId) => {
    const pane = get().getActiveGroup().panes.find((p) => p.id === paneId);
    const active = pane?.tabs.find((t) => t.id === pane.activeTabId);
    if (!active) return;
    const stepped = stepTabHistory(
      { history: active.history, index: active.historyIndex, maxLen: 50 },
      { type: "Forward" },
      normalizePathKey
    );
    if (!stepped.changed) return;
    const nextPath = stepped.state.history[stepped.state.index];
    if (active.pinned) {
      if (nextPath) get().openTab(paneId, nextPath, { activate: true });
      return;
    }
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((p) => {
          if (p.id !== paneId) return p;
          return {
            ...p,
            tabs: p.tabs.map((t) =>
              t.id === p.activeTabId
                ? {
                    ...t,
                    path: nextPath,
                    title: getTabTitle(nextPath),
                    historyIndex: stepped.state.index,
                    filterQuery: "",
                    recursiveSearch: false,
                  }
                : t
            ),
          };
        }),
      })),
    }));
  },

  jumpHistory: (paneId, index) => {
    const pane = get().getActiveGroup().panes.find((p) => p.id === paneId);
    const active = pane?.tabs.find((t) => t.id === pane.activeTabId);
    if (!active) return;
    const stepped = stepTabHistory(
      { history: active.history, index: active.historyIndex, maxLen: 50 },
      { type: "Jump", index },
      normalizePathKey
    );
    if (!stepped.changed) return;
    const nextPath = stepped.state.history[stepped.state.index];
    if (active.pinned) {
      if (nextPath) get().openTab(paneId, nextPath, { activate: true });
      return;
    }
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((p) => {
          if (p.id !== paneId) return p;
          return {
            ...p,
            tabs: p.tabs.map((t) =>
              t.id === p.activeTabId
                ? {
                    ...t,
                    path: nextPath,
                    title: getTabTitle(nextPath),
                    historyIndex: stepped.state.index,
                    filterQuery: "",
                    recursiveSearch: false,
                  }
                : t
            ),
          };
        }),
      })),
    }));
  },

  setTabSort: (paneId, field, dir) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          return {
            ...pane,
            tabs: pane.tabs.map((t) => {
              if (t.id !== pane.activeTabId) return t;
              const nextDir: SortDirection =
                dir ??
                (t.sortField === field
                  ? t.sortDir === "asc"
                    ? "desc"
                    : "asc"
                  : field === "size" || field === "modified"
                  ? "desc"
                  : "asc");
              return { ...t, sortField: field, sortDir: nextDir, sortExplicit: true };
            }),
          };
        }),
      })),
    }));
  },

  setTabViewMode: (paneId, viewMode) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          return {
            ...pane,
            tabs: pane.tabs.map((t) =>
              t.id === pane.activeTabId ? { ...t, viewMode } : t
            ),
          };
        }),
      })),
    }));
  },

  setTabGroupBy: (paneId, groupBy) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          return {
            ...pane,
            tabs: pane.tabs.map((t) =>
              t.id === pane.activeTabId ? { ...t, groupBy } : t
            ),
          };
        }),
      })),
    }));
  },

  setTabFilter: (paneId, query) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          return {
            ...pane,
            tabs: pane.tabs.map((t) =>
              t.id === pane.activeTabId ? { ...t, filterQuery: query } : t
            ),
          };
        }),
      })),
    }));
  },

  setTabRecursiveSearch: (paneId, enabled) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          return {
            ...pane,
            tabs: pane.tabs.map((t) =>
              t.id === pane.activeTabId ? { ...t, recursiveSearch: enabled } : t
            ),
          };
        }),
      })),
    }));
  },
});
