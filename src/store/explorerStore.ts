import { create } from "zustand";
import type {
  ClipboardState,
  ClosedTabRecord,
  FavoriteItem,
  GestureBinding,
  PaneCommandEvent,
  PaneCommandType,
  PaneState,
  PaneStatusSummary,
  ShellTypeInfo,
  SortDirection,
  SortField,
  SplitLayout,
  TabGroupWorkspace,
  TabState,
  ToastMessage,
  ViewMode,
} from "../types";
import { getTabTitle, normalizePathKey, uid } from "../utils";

export const DEFAULT_GESTURES: GestureBinding[] = [
  { pattern: "L", action: "nav.back" },
  { pattern: "R", action: "nav.forward" },
  { pattern: "U", action: "nav.up" },
  { pattern: "D", action: "tab.new" },
  { pattern: "DR", action: "tab.close" },
  { pattern: "UD", action: "nav.refresh" },
  { pattern: "RL", action: "tab.reopen" },
  { pattern: "UR", action: "tab.next" },
  { pattern: "UL", action: "tab.prev" },
  { pattern: "LR", action: "tab.dedupAll" },
  { pattern: "DL", action: "view.toggleFolderSize" },
  { pattern: "DU", action: "tab.pin" },
];

function createTab(path: string): TabState {
  return {
    id: uid("tab"),
    path,
    title: getTabTitle(path),
    history: [path],
    historyIndex: 0,
    pinned: false,
    sortField: "name",
    sortDir: "asc",
    viewMode: "details",
    filterQuery: "",
  };
}

function createPane(id: string, initialPath: string): PaneState {
  const firstTab = createTab(initialPath);
  return {
    id,
    tabs: [firstTab],
    activeTabId: firstTab.id,
  };
}

function createWorkspaceGroup(name: string, fallbackPath: string): TabGroupWorkspace {
  return {
    id: uid("grp"),
    name,
    panes: [
      createPane("pane-1", fallbackPath),
      createPane("pane-2", "D:\\Programs"),
      createPane("pane-3", "C:\\"),
      createPane("pane-4", fallbackPath),
    ],
    activePaneId: "pane-1",
  };
}

export function visiblePaneCount(layout: SplitLayout): number {
  if (layout === "1") return 1;
  if (layout === "2h" || layout === "2v") return 2;
  return 4;
}

function sortTabsPinnedFirst(tabs: TabState[]): TabState[] {
  const pinned = tabs.filter((t) => t.pinned);
  const unpinned = tabs.filter((t) => !t.pinned);
  return [...pinned, ...unpinned];
}

interface PersistedSessionV2 {
  version: 3;
  layout: SplitLayout;
  tabGroups: TabGroupWorkspace[];
  activeGroupId: string;
  favorites: FavoriteItem[];
  showHidden: boolean;
  showFolderSizes: boolean;
  showTreePane: boolean;
  gesturesEnabled: boolean;
  gestureThreshold: number;
  gestures: GestureBinding[];
}

export interface ExplorerStore {
  layout: SplitLayout;
  tabGroups: TabGroupWorkspace[];
  activeGroupId: string;
  favorites: FavoriteItem[];
  closedTabs: ClosedTabRecord[];
  clipboard: ClipboardState | null;
  showHidden: boolean;
  showFolderSizes: boolean;
  showTreePane: boolean;
  gesturesEnabled: boolean;
  gestureThreshold: number;
  gestures: GestureBinding[];
  settingsOpen: boolean;
  toasts: ToastMessage[];
  refreshCounters: Record<string, number>;
  shellTypes: Record<string, ShellTypeInfo>;
  paneSelections: Record<string, string[]>;
  paneStatuses: Record<string, PaneStatusSummary>;
  pendingCommand: PaneCommandEvent | null;

  // Helpers
  getActiveGroup: () => TabGroupWorkspace;

  // Session
  hydrateSession: (rawJson: string | null, fallbackPath: string) => void;
  exportSessionJson: () => string;

  // Tablacus Tab Groups (Group1, Group2, Group3...)
  setActiveGroup: (groupId: string) => void;
  addTabGroup: (name?: string, fallbackPath?: string) => void;
  renameTabGroup: (groupId: string, name: string) => void;
  duplicateTabGroup: (groupId: string) => void;
  deleteTabGroup: (groupId: string) => void;
  moveTabToGroup: (fromPaneId: string, tabId: string, targetGroupId: string) => void;

  // Favorites / Bookmarks
  addFavorite: (name: string, path: string) => void;
  renameFavorite: (id: string, name: string) => void;
  removeFavorite: (id: string) => void;

  // Layout & Pane
  setLayout: (layout: SplitLayout) => void;
  cycleLayout: () => void;
  setActivePane: (paneId: string) => void;
  triggerPaneRefresh: (paneId?: string) => void;
  triggerDirRefresh: (dirPath: string) => void;
  setPaneSelection: (paneId: string, paths: string[]) => void;
  setPaneStatus: (paneId: string, status: PaneStatusSummary) => void;
  dispatchPaneCommand: (type: PaneCommandType, paneId?: string) => void;

  // Tabs inside current group
  openTab: (paneId: string, path: string, opts?: { activate?: boolean }) => void;
  duplicateTab: (paneId: string, tabId: string, targetPaneId?: string) => void;
  closeTab: (paneId: string, tabId: string, forcePinned?: boolean) => void;
  reopenClosedTab: (paneId?: string) => void;
  setActiveTab: (paneId: string, tabId: string) => void;
  switchTabRelative: (paneId: string, delta: number) => void;
  togglePinTab: (paneId: string, tabId: string) => void;
  moveTabToPane: (fromPaneId: string, tabId: string, toPaneId: string) => void;
  reorderTab: (paneId: string, dragTabId: string, targetTabId: string) => void;

  // Duplicate tab removal
  countDuplicateTabsInPane: (paneId: string) => number;
  countDuplicateTabsAll: () => number;
  removeDuplicateTabsInPane: (paneId: string) => number;
  removeDuplicateTabsAll: () => number;

  // Navigation & Sorting
  navigateTab: (paneId: string, path: string, tabId?: string) => void;
  goBack: (paneId: string) => void;
  goForward: (paneId: string) => void;
  setTabSort: (paneId: string, field: SortField, dir?: SortDirection) => void;
  setTabViewMode: (paneId: string, mode: ViewMode) => void;
  setTabFilter: (paneId: string, query: string) => void;

  // View & Settings
  toggleHidden: () => void;
  toggleFolderSizes: () => void;
  toggleTreePane: () => void;
  setGesturesEnabled: (enabled: boolean) => void;
  setGestureThreshold: (px: number) => void;
  setGestures: (gestures: GestureBinding[]) => void;
  resetGestures: () => void;
  setSettingsOpen: (open: boolean) => void;
  setClipboard: (clip: ClipboardState | null) => void;
  mergeShellTypes: (types: Record<string, ShellTypeInfo>) => void;

  pushToast: (text: string, kind?: "info" | "success" | "error") => void;
  dismissToast: (id: string) => void;
}

function makeDefaultGroups(fallbackPath: string): TabGroupWorkspace[] {
  return [createWorkspaceGroup("Group1", fallbackPath)];
}

const BOOT_GROUPS = makeDefaultGroups("C:\\");
let cmdSeq = 0;

function updateActiveGroup(
  groups: TabGroupWorkspace[],
  activeGroupId: string,
  updater: (g: TabGroupWorkspace) => TabGroupWorkspace
): TabGroupWorkspace[] {
  return groups.map((g) => (g.id === activeGroupId ? updater(g) : g));
}

export const useExplorerStore = create<ExplorerStore>((set, get) => ({
  layout: "2h",
  tabGroups: BOOT_GROUPS,
  activeGroupId: BOOT_GROUPS[0].id,
  favorites: [],
  closedTabs: [],
  clipboard: null,
  showHidden: false,
  showFolderSizes: true,
  showTreePane: true,
  gesturesEnabled: true,
  gestureThreshold: 26,
  gestures: DEFAULT_GESTURES,
  settingsOpen: false,
  toasts: [],
  refreshCounters: {},
  shellTypes: {},
  paneSelections: {},
  paneStatuses: {},
  pendingCommand: null,

  getActiveGroup: () => {
    const s = get();
    return s.tabGroups.find((g) => g.id === s.activeGroupId) ?? s.tabGroups[0];
  },

  hydrateSession: (rawJson, fallbackPath) => {
    if (!rawJson) {
      const defaults = makeDefaultGroups(fallbackPath);
      set({
        tabGroups: defaults,
        activeGroupId: defaults[0].id,
        layout: "2h",
      });
      return;
    }
    try {
      const parsed = JSON.parse(rawJson) as Partial<PersistedSessionV2>;
      if (parsed.version !== 3 || !Array.isArray(parsed.tabGroups) || parsed.tabGroups.length === 0) {
        const defaults = makeDefaultGroups(fallbackPath);
        set({
          tabGroups: defaults,
          activeGroupId: defaults[0].id,
          layout: "2h",
        });
        return;
      }

      const tabGroups: TabGroupWorkspace[] = parsed.tabGroups.map((g, gi) => {
        const panes =
          Array.isArray(g.panes) && g.panes.length > 0
            ? g.panes.slice(0, 4).map((p, pi) => {
                const tabs =
                  Array.isArray(p.tabs) && p.tabs.length > 0
                    ? p.tabs.map((t) => ({
                        ...createTab(t.path || fallbackPath),
                        ...t,
                        viewMode: (t.viewMode === "medium" || t.viewMode === "large"
                          ? t.viewMode
                          : "details") as ViewMode,
                        title: t.title || getTabTitle(t.path || fallbackPath),
                        history:
                          Array.isArray(t.history) && t.history.length > 0
                            ? t.history
                            : [t.path || fallbackPath],
                        historyIndex:
                          typeof t.historyIndex === "number" ? t.historyIndex : 0,
                        filterQuery: "",
                      }))
                    : [createTab(fallbackPath)];
                const activeTabId = tabs.some((t) => t.id === p.activeTabId)
                  ? p.activeTabId
                  : tabs[0].id;
                return {
                  id: p.id || `pane-${pi + 1}`,
                  tabs: sortTabsPinnedFirst(tabs),
                  activeTabId,
                };
              })
            : createWorkspaceGroup(`Group${gi + 1}`, fallbackPath).panes;

        while (panes.length < 4) {
          panes.push(createPane(`pane-${panes.length + 1}`, fallbackPath));
        }
        return {
          id: g.id || uid("grp"),
          name: g.name || `Group${gi + 1}`,
          panes,
          activePaneId: panes.some((p) => p.id === g.activePaneId)
            ? g.activePaneId
            : panes[0].id,
        };
      });

      const layout: SplitLayout =
        parsed.layout === "1" ||
        parsed.layout === "2h" ||
        parsed.layout === "2v" ||
        parsed.layout === "4"
          ? parsed.layout
          : "2h";

      set({
        layout,
        tabGroups,
        activeGroupId: tabGroups.some((g) => g.id === parsed.activeGroupId)
          ? parsed.activeGroupId!
          : tabGroups[0].id,
        favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [],
        showHidden: Boolean(parsed.showHidden),
        showFolderSizes: parsed.showFolderSizes ?? true,
        showTreePane: parsed.showTreePane ?? true,
        gesturesEnabled: parsed.gesturesEnabled ?? true,
        gestureThreshold: parsed.gestureThreshold ?? 26,
        gestures:
          Array.isArray(parsed.gestures) && parsed.gestures.length > 0
            ? parsed.gestures
            : DEFAULT_GESTURES,
      });
    } catch {
      const defaults = makeDefaultGroups(fallbackPath);
      set({ tabGroups: defaults, activeGroupId: defaults[0].id });
    }
  },

  exportSessionJson: () => {
    const s = get();
    const data: PersistedSessionV2 = {
      version: 3,
      layout: s.layout,
      tabGroups: s.tabGroups,
      activeGroupId: s.activeGroupId,
      favorites: s.favorites,
      showHidden: s.showHidden,
      showFolderSizes: s.showFolderSizes,
      showTreePane: s.showTreePane,
      gesturesEnabled: s.gesturesEnabled,
      gestureThreshold: s.gestureThreshold,
      gestures: s.gestures,
    };
    return JSON.stringify(data, null, 2);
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

    // Pick next GroupN name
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
      return { tabGroups: remaining, activeGroupId };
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
    set((s) => {
      const count = visiblePaneCount(layout);
      return {
        layout,
        tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => {
          const visible = g.panes.slice(0, count);
          const stillVisible = visible.some((p) => p.id === g.activePaneId);
          return {
            ...g,
            activePaneId: stillVisible ? g.activePaneId : visible[0].id,
          };
        }),
      };
    });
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

  setPaneSelection: (paneId, paths) =>
    set((s) => ({
      paneSelections: { ...s.paneSelections, [paneId]: paths },
    })),

  setPaneStatus: (paneId, status) =>
    set((s) => ({
      paneStatuses: { ...s.paneStatuses, [paneId]: status },
    })),

  dispatchPaneCommand: (type, paneId) => {
    const target = paneId ?? get().getActiveGroup().activePaneId;
    set({ pendingCommand: { seq: ++cmdSeq, paneId: target, type } });
  },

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
      return { refreshCounters: next };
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
      return changed ? { refreshCounters: next } : s;
    });
  },

  // === Tabs ===
  openTab: (paneId, path, opts) => {
    const activate = opts?.activate ?? true;
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        activePaneId: paneId,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          const tab = createTab(path);
          return {
            ...pane,
            tabs: [...pane.tabs, tab],
            activeTabId: activate ? tab.id : pane.activeTabId,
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
          const idx = pane.tabs.findIndex((t) => t.id === tabId);
          if (idx === -1) return pane;
          const target = pane.tabs[idx];
          if (target.pinned && !forcePinned) return pane;
          if (pane.tabs.length <= 1) return pane;
          closedRec = {
            groupId: g.id,
            paneId,
            path: target.path,
            title: target.title,
          };
          const remaining = pane.tabs.filter((t) => t.id !== tabId);
          const activeTabId =
            pane.activeTabId === tabId
              ? remaining[Math.min(idx, remaining.length - 1)].id
              : pane.activeTabId;
          return { ...pane, tabs: remaining, activeTabId };
        }),
      }));
      return {
        tabGroups,
        closedTabs: closedRec
          ? [closedRec, ...s.closedTabs].slice(0, 30)
          : s.closedTabs,
      };
    });
  },

  reopenClosedTab: (paneId) => {
    const s = get();
    if (s.closedTabs.length === 0) {
      s.pushToast("復元できるタブがありません", "info");
      return;
    }
    const [latest, ...rest] = s.closedTabs;
    const targetPane = paneId ?? latest.paneId ?? s.getActiveGroup().activePaneId;
    set({ closedTabs: rest });
    get().openTab(targetPane, latest.path, { activate: true });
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
    if (!pane || pane.tabs.length <= 1) return;
    const idx = pane.tabs.findIndex((t) => t.id === pane.activeTabId);
    const nextIdx = (idx + delta + pane.tabs.length) % pane.tabs.length;
    get().setActiveTab(paneId, pane.tabs[nextIdx].id);
  },

  togglePinTab: (paneId, tabId) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          const updated = pane.tabs.map((t) =>
            t.id === tabId ? { ...t, pinned: !t.pinned } : t
          );
          return { ...pane, tabs: updated };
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
          return { ...pane, tabs: nextTabs };
        }),
      })),
    }));
  },

  // === Duplicate Tab Removal ===
  countDuplicateTabsInPane: (paneId) => {
    const pane = get().getActiveGroup().panes.find((p) => p.id === paneId);
    if (!pane) return 0;
    const seen = new Set<string>();
    let dups = 0;
    for (const t of pane.tabs) {
      if (t.pinned) seen.add(normalizePathKey(t.path));
    }
    for (const t of pane.tabs) {
      if (t.pinned) continue;
      const k = normalizePathKey(t.path);
      if (seen.has(k)) dups++;
      else seen.add(k);
    }
    return dups;
  },

  countDuplicateTabsAll: () => {
    const s = get();
    const visible = s.getActiveGroup().panes.slice(0, visiblePaneCount(s.layout));
    const seen = new Set<string>();
    let dups = 0;
    for (const pane of visible) {
      for (const t of pane.tabs) {
        if (t.pinned) seen.add(normalizePathKey(t.path));
      }
    }
    for (const pane of visible) {
      for (const t of pane.tabs) {
        if (t.pinned) continue;
        const k = normalizePathKey(t.path);
        if (seen.has(k)) dups++;
        else seen.add(k);
      }
    }
    return dups;
  },

  removeDuplicateTabsInPane: (paneId) => {
    let removedCount = 0;
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          const seen = new Set<string>();
          const keepIds = new Set<string>();
          for (const t of pane.tabs) {
            if (t.pinned) {
              keepIds.add(t.id);
              seen.add(normalizePathKey(t.path));
            }
          }
          const active = pane.tabs.find((t) => t.id === pane.activeTabId);
          if (active && !keepIds.has(active.id)) {
            const k = normalizePathKey(active.path);
            if (!seen.has(k)) {
              keepIds.add(active.id);
              seen.add(k);
            }
          }
          for (const t of pane.tabs) {
            if (keepIds.has(t.id)) continue;
            const k = normalizePathKey(t.path);
            if (!seen.has(k)) {
              keepIds.add(t.id);
              seen.add(k);
            }
          }
          const kept = pane.tabs.filter((t) => keepIds.has(t.id));
          removedCount = pane.tabs.length - kept.length;
          if (removedCount === 0) return pane;
          const activeTabId = keepIds.has(pane.activeTabId)
            ? pane.activeTabId
            : kept[0].id;
          return { ...pane, tabs: kept, activeTabId };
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
    let removedCount = 0;
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => {
        const count = visiblePaneCount(s.layout);
        const seen = new Set<string>();
        const keepMap = new Map<string, Set<string>>();

        for (let i = 0; i < count; i++) {
          const pane = g.panes[i];
          const keep = new Set<string>();
          for (const t of pane.tabs) {
            if (t.pinned) {
              keep.add(t.id);
              seen.add(normalizePathKey(t.path));
            }
          }
          keepMap.set(pane.id, keep);
        }

        const ordered = Array.from({ length: count }, (_, i) => i).sort((a, b) =>
          g.panes[a].id === g.activePaneId
            ? -1
            : g.panes[b].id === g.activePaneId
            ? 1
            : a - b
        );

        for (const idx of ordered) {
          const pane = g.panes[idx];
          const keep = keepMap.get(pane.id)!;
          const active = pane.tabs.find((t) => t.id === pane.activeTabId);
          if (active && !keep.has(active.id)) {
            const k = normalizePathKey(active.path);
            if (!seen.has(k)) {
              keep.add(active.id);
              seen.add(k);
            }
          }
          for (const t of pane.tabs) {
            if (keep.has(t.id)) continue;
            const k = normalizePathKey(t.path);
            if (!seen.has(k)) {
              keep.add(t.id);
              seen.add(k);
            }
          }
          if (keep.size === 0 && pane.tabs.length > 0) {
            keep.add(pane.activeTabId || pane.tabs[0].id);
          }
        }

        return {
          ...g,
          panes: g.panes.map((pane, i) => {
            if (i >= count) return pane;
            const keep = keepMap.get(pane.id)!;
            const kept = pane.tabs.filter((t) => keep.has(t.id));
            removedCount += pane.tabs.length - kept.length;
            const activeTabId = keep.has(pane.activeTabId)
              ? pane.activeTabId
              : kept[0].id;
            return { ...pane, tabs: kept, activeTabId };
          }),
        };
      }),
    }));

    if (removedCount > 0) {
      get().pushToast(`重複タブを ${removedCount} 件閉じました`, "success");
    } else {
      get().pushToast("重複しているタブはありません", "info");
    }
    return removedCount;
  },

  // === Navigation ===
  navigateTab: (paneId, path, tabId) => {
    const clean = path.trim();
    if (!clean) return;
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        activePaneId: paneId,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          const targetId = tabId ?? pane.activeTabId;
          return {
            ...pane,
            tabs: pane.tabs.map((t) => {
              if (t.id !== targetId) return t;
              if (normalizePathKey(t.path) === normalizePathKey(clean)) {
                return { ...t, filterQuery: "" };
              }
              const nextHistory = [
                ...t.history.slice(0, t.historyIndex + 1),
                clean,
              ].slice(-50);
              return {
                ...t,
                path: clean,
                title: getTabTitle(clean),
                history: nextHistory,
                historyIndex: nextHistory.length - 1,
                filterQuery: "",
              };
            }),
          };
        }),
      })),
    }));
  },

  goBack: (paneId) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          return {
            ...pane,
            tabs: pane.tabs.map((t) => {
              if (t.id !== pane.activeTabId || t.historyIndex <= 0) return t;
              const nextIdx = t.historyIndex - 1;
              const nextPath = t.history[nextIdx];
              return {
                ...t,
                path: nextPath,
                title: getTabTitle(nextPath),
                historyIndex: nextIdx,
                filterQuery: "",
              };
            }),
          };
        }),
      })),
    }));
  },

  goForward: (paneId) => {
    set((s) => ({
      tabGroups: updateActiveGroup(s.tabGroups, s.activeGroupId, (g) => ({
        ...g,
        panes: g.panes.map((pane) => {
          if (pane.id !== paneId) return pane;
          return {
            ...pane,
            tabs: pane.tabs.map((t) => {
              if (
                t.id !== pane.activeTabId ||
                t.historyIndex >= t.history.length - 1
              )
                return t;
              const nextIdx = t.historyIndex + 1;
              const nextPath = t.history[nextIdx];
              return {
                ...t,
                path: nextPath,
                title: getTabTitle(nextPath),
                historyIndex: nextIdx,
                filterQuery: "",
              };
            }),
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
              return { ...t, sortField: field, sortDir: nextDir };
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

  toggleHidden: () => set((s) => ({ showHidden: !s.showHidden })),
  toggleFolderSizes: () => set((s) => ({ showFolderSizes: !s.showFolderSizes })),
  toggleTreePane: () => set((s) => ({ showTreePane: !s.showTreePane })),
  setGesturesEnabled: (enabled) => set({ gesturesEnabled: enabled }),
  setGestureThreshold: (px) =>
    set({ gestureThreshold: Math.max(12, Math.min(80, px)) }),
  setGestures: (gestures) => set({ gestures }),
  resetGestures: () => set({ gestures: DEFAULT_GESTURES }),
  setSettingsOpen: (open) => set({ settingsOpen: open }),
  setClipboard: (clip) => set({ clipboard: clip }),
  mergeShellTypes: (types) =>
    set((s) => ({ shellTypes: { ...s.shellTypes, ...types } })),

  pushToast: (text, kind = "info") => {
    const id = uid("toast");
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, kind }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 2400);
  },

  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
