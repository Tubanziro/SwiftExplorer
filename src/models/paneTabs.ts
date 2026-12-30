export interface PaneTabItem {
  id: string;
  path: string;
  pinned: boolean;
}

export interface PaneTabsState<T extends PaneTabItem> {
  tabs: readonly T[];
  activeTabId: string;
  closedPaths: readonly string[];
  maxClosed: number;
}

export type PaneTabsEvent<T extends PaneTabItem> =
  | { type: "Open"; tab: T; activate: boolean }
  | { type: "Close"; tabId: string; forcePinned: boolean }
  | { type: "ReopenClosed"; createTab: (path: string) => T }
  | { type: "TogglePin"; tabId: string }
  | { type: "SwitchRelative"; delta: number }
  | { type: "Dedup"; normalizeKey: (path: string) => string };

export type PaneTabsOutcome =
  | "Noop"
  | "Opened"
  | "Closed"
  | "BlockedPinned"
  | "BlockedLast"
  | "Reopened"
  | "Pinned"
  | "Unpinned"
  | "Switched"
  | "Deduped";

export function stepPaneTabs<T extends PaneTabItem>(
  state: PaneTabsState<T>,
  event: PaneTabsEvent<T>
): {
  state: PaneTabsState<T>;
  outcome: PaneTabsOutcome;
  removedCount: number;
  closedPath: string | null;
} {
  const maxClosed = Math.max(1, state.maxClosed);

  switch (event.type) {
    case "Open": {
      const nextTabs = [...state.tabs, event.tab];
      return {
        state: {
          ...state,
          tabs: nextTabs,
          activeTabId: event.activate ? event.tab.id : state.activeTabId,
        },
        outcome: "Opened",
        removedCount: 0,
        closedPath: null,
      };
    }

    case "Close": {
      const idx = state.tabs.findIndex((t) => t.id === event.tabId);
      if (idx === -1) {
        return { state, outcome: "Noop", removedCount: 0, closedPath: null };
      }
      const target = state.tabs[idx];
      if (target.pinned && !event.forcePinned) {
        return {
          state,
          outcome: "BlockedPinned",
          removedCount: 0,
          closedPath: null,
        };
      }
      if (state.tabs.length <= 1) {
        return {
          state,
          outcome: "BlockedLast",
          removedCount: 0,
          closedPath: null,
        };
      }
      const remaining = state.tabs.filter((t) => t.id !== event.tabId);
      const activeTabId =
        state.activeTabId === event.tabId
          ? remaining[Math.min(idx, remaining.length - 1)].id
          : state.activeTabId;
      return {
        state: {
          ...state,
          tabs: remaining,
          activeTabId,
          closedPaths: [target.path, ...state.closedPaths].slice(0, maxClosed),
        },
        outcome: "Closed",
        removedCount: 1,
        closedPath: target.path,
      };
    }

    case "ReopenClosed": {
      if (state.closedPaths.length === 0) {
        return { state, outcome: "Noop", removedCount: 0, closedPath: null };
      }
      const [latest, ...rest] = state.closedPaths;
      const reopened = event.createTab(latest);
      return {
        state: {
          ...state,
          tabs: [...state.tabs, reopened],
          activeTabId: reopened.id,
          closedPaths: rest,
        },
        outcome: "Reopened",
        removedCount: 0,
        closedPath: null,
      };
    }

    case "TogglePin": {
      const target = state.tabs.find((t) => t.id === event.tabId);
      if (!target) {
        return { state, outcome: "Noop", removedCount: 0, closedPath: null };
      }
      const nextPinned = !target.pinned;
      const updated = state.tabs.map((t) =>
        t.id === event.tabId ? { ...t, pinned: nextPinned } : t
      );
      return {
        state: {
          ...state,
          tabs: updated,
        },
        outcome: nextPinned ? "Pinned" : "Unpinned",
        removedCount: 0,
        closedPath: null,
      };
    }

    case "SwitchRelative": {
      if (state.tabs.length <= 1 || event.delta === 0) {
        return { state, outcome: "Noop", removedCount: 0, closedPath: null };
      }
      const idx = state.tabs.findIndex((t) => t.id === state.activeTabId);
      const curIdx = idx === -1 ? 0 : idx;
      const nextIdx =
        (((curIdx + event.delta) % state.tabs.length) + state.tabs.length) %
        state.tabs.length;
      if (nextIdx === curIdx) {
        return { state, outcome: "Noop", removedCount: 0, closedPath: null };
      }
      return {
        state: {
          ...state,
          activeTabId: state.tabs[nextIdx].id,
        },
        outcome: "Switched",
        removedCount: 0,
        closedPath: null,
      };
    }

    case "Dedup": {
      const seen = new Set<string>();
      const keepIds = new Set<string>();
      for (const t of state.tabs) {
        if (t.pinned) {
          keepIds.add(t.id);
          seen.add(event.normalizeKey(t.path));
        }
      }
      const active = state.tabs.find((t) => t.id === state.activeTabId);
      if (active && !keepIds.has(active.id)) {
        const k = event.normalizeKey(active.path);
        if (!seen.has(k)) {
          keepIds.add(active.id);
          seen.add(k);
        }
      }
      for (const t of state.tabs) {
        if (keepIds.has(t.id)) continue;
        const k = event.normalizeKey(t.path);
        if (!seen.has(k)) {
          keepIds.add(t.id);
          seen.add(k);
        }
      }
      const kept = state.tabs.filter((t) => keepIds.has(t.id));
      const removedCount = state.tabs.length - kept.length;
      if (removedCount === 0) {
        return { state, outcome: "Noop", removedCount: 0, closedPath: null };
      }
      const activeTabId = keepIds.has(state.activeTabId)
        ? state.activeTabId
        : kept[0].id;
      return {
        state: {
          ...state,
          tabs: kept,
          activeTabId,
        },
        outcome: "Deduped",
        removedCount,
        closedPath: null,
      };
    }
  }
}
