import type {
  PaneState,
  SplitLayout,
  TabGroupWorkspace,
  TabState,
} from "../../types";
import { getTabTitle, normalizePathKey, uid } from "../../utils";
import {
  addClosedTabs,
  createWorkspaceGroup,
  makeDefaultGroups,
  sortTabsPinnedFirst,
  updateActiveGroup,
  visiblePaneCount,
  withVisibleActivePane,
} from "../sessionHelpers";
import type { ExplorerSlice, ExplorerStore } from "./types";

const BOOT_GROUPS = makeDefaultGroups("C:\\");
let cmdSeq = 0;

export type GroupsLayoutSliceKeys =
  | "layout"
  | "tabGroups"
  | "activeGroupId"
  | "favorites"
  | "recentPaths"
  | "closedTabs"
  | "addressFocusSeq"
  | "sidebarRefreshSeq"
  | "lastSidebarChangedDir"
  | "refreshCounters"
  | "paneSelections"
  | "paneSelectionDetails"
  | "paneStatuses"
  | "pendingCommand"
  | "getActiveGroup"
  | "setActiveGroup"
  | "addTabGroup"
  | "renameTabGroup"
  | "setTabGroupColor"
  | "duplicateTabGroup"
  | "deleteTabGroup"
  | "moveTabToGroup"
  | "addFavorite"
  | "renameFavorite"
  | "removeFavorite"
  | "setLayout"
  | "cycleLayout"
  | "setActivePane"
  | "cycleActivePane"
  | "focusPaneByIndex"
  | "swapPanes"
  | "triggerPaneRefresh"
  | "triggerDirRefresh"
  | "setPaneSelection"
  | "setPaneSelectionDetail"
  | "setPaneStatus"
  | "dispatchPaneCommand"
  | "consumePaneCommand"
  | "requestAddressFocus";

export const createGroupsLayoutSlice: ExplorerSlice<
  Pick<ExplorerStore, GroupsLayoutSliceKeys>
> = (set, get) => ({
  layout: "2h",
  tabGroups: BOOT_GROUPS,
  activeGroupId: BOOT_GROUPS[0].id,
  favorites: [],
  recentPaths: [],
  closedTabs: [],
  addressFocusSeq: 0,
  sidebarRefreshSeq: 0,
  lastSidebarChangedDir: null,
  refreshCounters: {},
  paneSelections: {},
  paneSelectionDetails: {},
  paneStatuses: {},
  pendingCommand: null,

  getActiveGroup: () => {
    const s = get();
    return s.tabGroups.find((g) => g.id === s.activeGroupId) ?? s.tabGroups[0];
  },

  // === Tablacus-style Tab Groups ===
  setActiveGroup: (groupId) => {
    set((s) =>
      s.tabGroups.some((g) => g.id === groupId) ? { activeGroupId: groupId } : s
    );
  },

  addTabGroup: (name, fallbackPath) => {
    const s = get();
    const activeGroup = s.getActiveGroup();
    const activePane =
      activeGroup.panes.find((p) => p.id === activeGroup.activePaneId) ??
      activeGroup.panes[0];
    const seedPath =
      fallbackPath ??
      activePane.tabs.find((t) => t.id === activePane.activeTabId)?.path ??
      "C:\\";

    let nextNum = s.tabGroups.length + 1;
    const existingNames = new Set(s.tabGroups.map((g) => g.name.toLowerCase()));
    while (existingNames.has(`group${nextNum}`)) {
      nextNum++;
    }
    const groupName = name?.trim() || `Group${nextNum}`;
    const created = createWorkspaceGroup(groupName, seedPath);
    set({
      tabGroups: [...s.tabGroups, created],
      activeGroupId: created.id,
    });
  },

  renameTabGroup: (groupId, name) => {
    const clean = name.trim();
    if (!clean) return;
    set((s) => ({
      tabGroups: s.tabGroups.map((g) =>
        g.id === groupId ? { ...g, name: clean } : g
      ),
    }));
  },

  setTabGroupColor: (groupId, color) => {
    set((s) => ({
      tabGroups: s.tabGroups.map((g) =>
        g.id === groupId ? { ...g, color: color || undefined } : g
      ),
    }));
  },

  duplicateTabGroup: (groupId) => {
    const s = get();
    const src = s.tabGroups.find((g) => g.id === groupId);
    if (!src) return;
    let nextNum = s.tabGroups.length + 1;
    const existingNames = new Set(s.tabGroups.map((g) => g.name.toLowerCase()));
    while (existingNames.has(`group${nextNum}`)) nextNum++;
    const cloned: TabGroupWorkspace = {
      id: uid("grp"),
      name: `Group${nextNum}`,
      activePaneId: src.activePaneId,
      panes: src.panes.map((p) => {
        const tabs = p.tabs.map((t) => ({ ...t, id: uid("tab") }));
        const origIdx = Math.max(
          0,
          p.tabs.findIndex((t) => t.id === p.activeTabId)
        );
        return {
          id: p.id,
          tabs,
          activeTabId: tabs[origIdx]?.id ?? tabs[0].id,
        };
      }),
    };
    set({
      tabGroups: [...s.tabGroups, cloned],
      activeGroupId: cloned.id,
    });
  },

  deleteTabGroup: (groupId) => {
    set((s) => {
      if (s.tabGroups.length <= 1) return s;
      const idx = s.tabGroups.findIndex((g) => g.id === groupId);
      if (idx === -1) return s;
      const remaining = s.tabGroups.filter((g) => g.id !== groupId);
      const activeGroupId =
        s.activeGroupId === groupId
          ? remaining[Math.min(idx, remaining.length - 1)].id
          : s.activeGroupId;
      const closed = s.tabGroups[idx].panes
        .slice(0, visiblePaneCount(s.layout))
        .flatMap((p) => p.tabs.map((tab) => ({ paneId: p.id, tab })));
      return {
        tabGroups: remaining,
        activeGroupId,
        closedTabs: addClosedTabs(s.closedTabs, closed),
      };
    });
  },

  moveTabToGroup: (fromPaneId, tabId, targetGroupId) => {
    const s = get();
    if (targetGroupId === s.activeGroupId) return;
    const activeGroup = s.getActiveGroup();
    const srcPane = activeGroup.panes.find((p) => p.id === fromPaneId);
    const srcTab = srcPane?.tabs.find((t) => t.id === tabId);
    if (!srcPane || !srcTab) return;

    set((state) => {
      const movedTab: TabState = { ...srcTab, id: uid("tab") };
      const tabGroups = state.tabGroups.map((g) => {
        if (g.id === state.activeGroupId) {
          return {
            ...g,
            panes: g.panes.map((p) => {
              if (p.id !== fromPaneId || p.tabs.length <= 1) return p;
              const remaining = p.tabs.filter((t) => t.id !== tabId);
              const activeTabId =
                p.activeTabId === tabId ? remaining[0].id : p.activeTabId;
              return { ...p, tabs: remaining, activeTabId };
            }),
          };
        }
        if (g.id === targetGroupId) {
          return {
            ...g,
            panes: g.panes.map((p) => {
              if (p.id !== fromPaneId) return p;
              return {
                ...p,
                tabs: sortTabsPinnedFirst([...p.tabs, movedTab]),
                activeTabId: movedTab.id,
              };
            }),
          };
        }
        return g;
      });
      return { tabGroups };
    });
    const destName =
      get().tabGroups.find((g) => g.id === targetGroupId)?.name ?? "";
    get().pushToast(`タブを ${destName} へ移動しました`, "info");
  },

  // === Favorites / Bookmarks ===
  addFavorite: (name, path) => {
    const key = normalizePathKey(path);
    set((s) => {
      if (s.favorites.some((f) => normalizePathKey(f.path) === key)) {
        return s;
      }
      return {
        favorites: [
          ...s.favorites,
          { id: uid("fav"), name: name || getTabTitle(path), path },
        ],
      };
    });
    get().pushToast(
      `ブックマークに追加しました: ${name || getTabTitle(path)}`,
      "success"
    );
  },

  renameFavorite: (id, name) => {
    const clean = name.trim();
    if (!clean) return;
    set((s) => ({
      favorites: s.favorites.map((f) =>
        f.id === id ? { ...f, name: clean } : f
      ),
    }));
  },

  removeFavorite: (id) => {
    set((s) => ({ favorites: s.favorites.filter((f) => f.id !== id) }));
  },

  // === Layout & Pane ===
  setLayout: (layout) => {
    set((s) => ({
      layout,
      // The layout is shared, so groups in the background are affected as well
      tabGroups: s.tabGroups.map((g) => withVisibleActivePane(g, layout)),
    }));
  },

  cycleLayout: () => {
    const order: SplitLayout[] = ["1", "2h", "2v", "4"];
    const cur = get().layout;
    const next = order[(order.indexOf(cur) + 1) % order.length];
    get().setLayout(next);
  },

  setActivePane: (paneId) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        activePaneId: paneId,
      })),
    }));
  },

  cycleActivePane: (delta = 1) => {
    const s = get();
    const g = s.getActiveGroup();
    const visible = g.panes.slice(0, visiblePaneCount(s.layout));
    if (visible.length <= 1) return;
    const idx = Math.max(0, visible.findIndex((p) => p.id === g.activePaneId));
    const next = visible[(idx + delta + visible.length) % visible.length];
    if (next) {
      s.setActivePane(next.id);
      setTimeout(() => {
        const el = document.querySelector<HTMLElement>(
          `[data-pane-id="${next.id}"] .filelist-scroll`
        );
        el?.focus();
      }, 0);
    }
  },

  focusPaneByIndex: (index) => {
    const s = get();
    const g = s.getActiveGroup();
    const visible = g.panes.slice(0, visiblePaneCount(s.layout));
    const target = visible[index];
    if (!target) return;
    s.setActivePane(target.id);
    setTimeout(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-pane-id="${target.id}"] .filelist-scroll`
      );
      el?.focus();
    }, 0);
  },

  swapPanes: () => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => {
        if (g.panes.length < 2) return g;
        const [p0, p1, ...rest] = g.panes;
        const swapped0: PaneState = {
          id: p0.id,
          tabs: p1.tabs,
          activeTabId: p1.activeTabId,
        };
        const swapped1: PaneState = {
          id: p1.id,
          tabs: p0.tabs,
          activeTabId: p0.activeTabId,
        };
        return {
          ...g,
          panes: [swapped0, swapped1, ...rest],
          activePaneId:
            g.activePaneId === p0.id
              ? p1.id
              : g.activePaneId === p1.id
              ? p0.id
              : g.activePaneId,
        };
      }),
    }));
    get().pushToast("ペインを入れ替えました", "info");
  },

  setPaneSelection: (paneId, paths) =>
    set((s) => ({
      paneSelections: { ...s.paneSelections, [paneId]: paths },
    })),

  setPaneSelectionDetail: (paneId, detail) =>
    set((s) => ({
      paneSelectionDetails: { ...s.paneSelectionDetails, [paneId]: detail },
    })),

  setPaneStatus: (paneId, status) =>
    set((s) => ({
      paneStatuses: { ...s.paneStatuses, [paneId]: status },
    })),

  dispatchPaneCommand: (type, paneId) => {
    const s = get();
    const g = s.getActiveGroup();
    const target = paneId ?? g.activePaneId;
    const isVisible = g.panes
      .slice(0, visiblePaneCount(s.layout))
      .some((p) => p.id === target);
    // Nobody would pick it up now, but it would run whenever that pane appears later
    if (!isVisible) return;
    set({ pendingCommand: { seq: ++cmdSeq, paneId: target, type } });
  },

  consumePaneCommand: (seq) =>
    set((s) => (s.pendingCommand?.seq === seq ? { pendingCommand: null } : s)),

  requestAddressFocus: () =>
    set((s) => ({ addressFocusSeq: s.addressFocusSeq + 1 })),

  triggerPaneRefresh: (paneId) => {
    set((s) => {
      const next = { ...s.refreshCounters };
      if (paneId) {
        next[paneId] = (next[paneId] ?? 0) + 1;
      } else {
        for (const p of s.getActiveGroup().panes) {
          next[p.id] = (next[p.id] ?? 0) + 1;
        }
      }
      return {
        refreshCounters: next,
        sidebarRefreshSeq: s.sidebarRefreshSeq + 1,
        lastSidebarChangedDir: null,
      };
    });
  },

  triggerDirRefresh: (dirPath) => {
    const key = normalizePathKey(dirPath);
    set((s) => {
      const next = { ...s.refreshCounters };
      let changed = false;
      for (const pane of s.getActiveGroup().panes) {
        const active = pane.tabs.find((t) => t.id === pane.activeTabId);
        if (active && normalizePathKey(active.path) === key) {
          next[pane.id] = (next[pane.id] ?? 0) + 1;
          changed = true;
        }
      }
      return changed
        ? {
            refreshCounters: next,
            sidebarRefreshSeq: s.sidebarRefreshSeq + 1,
            lastSidebarChangedDir: dirPath,
          }
        : {
            sidebarRefreshSeq: s.sidebarRefreshSeq + 1,
            lastSidebarChangedDir: dirPath,
          };
    });
  },
});
