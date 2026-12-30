import type {
  ClosedTabRecord,
  ColumnWidths,
  FavoriteItem,
  GestureActionId,
  GestureBinding,
  GroupByMode,
  ListDensity,
  PaneState,
  SplitLayout,
  TabGroupWorkspace,
  TabState,
  ThemeMode,
} from "../types";
import {
  DEFAULT_SHORTCUTS,
  GESTURE_ACTION_LABELS,
  getTabTitle,
  isPcPath,
  normalizePathKey,
  uid,
} from "../utils";

export const DEFAULT_COL_WIDTHS: ColumnWidths = {
  name: 196,
  size: 86,
  type: 106,
  modified: 120,
};

export const DEFAULT_SIDEBAR_WIDTH = 222;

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

export const GROUP_COLORS: { id: string; label: string; hex: string }[] = [
  { id: "", label: "なし", hex: "transparent" },
  { id: "#0067c0", label: "ブルー", hex: "#0067c0" },
  { id: "#0e8a6d", label: "エメラルド", hex: "#0e8a6d" },
  { id: "#7c3aed", label: "バイオレット", hex: "#7c3aed" },
  { id: "#d97706", label: "アンバー", hex: "#d97706" },
  { id: "#e11d48", label: "ローズ", hex: "#e11d48" },
  { id: "#0284c7", label: "スカイ", hex: "#0284c7" },
  { id: "#475569", label: "スレート", hex: "#475569" },
];

export function createTab(path: string): TabState {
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
    recursiveSearch: false,
  };
}

export function createPane(id: string, initialPath: string): PaneState {
  const firstTab = createTab(initialPath);
  return {
    id,
    tabs: [firstTab],
    activeTabId: firstTab.id,
  };
}

export function createWorkspaceGroup(
  name: string,
  fallbackPath: string
): TabGroupWorkspace {
  return {
    id: uid("grp"),
    name,
    panes: [
      createPane("pane-1", fallbackPath),
      createPane("pane-2", fallbackPath),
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

/** Points the group at a pane that is on screen, or commands would go to one that is not. */
export function withVisibleActivePane(
  group: TabGroupWorkspace,
  layout: SplitLayout
): TabGroupWorkspace {
  const visible = group.panes.slice(0, visiblePaneCount(layout));
  return visible.some((p) => p.id === group.activePaneId)
    ? group
    : { ...group, activePaneId: visible[0].id };
}

export interface DedupPlan {
  /** Tabs to keep, by pane id. */
  keep: Map<string, Set<string>>;
  removedCount: number;
}

/**
 * Decides which tabs of the visible panes stay when duplicates are closed. The count shown on the
 * button comes from here too, so that it always matches what a click does.
 */
export function planDedupVisiblePanes(
  group: TabGroupWorkspace,
  layout: SplitLayout
): DedupPlan {
  const panes = group.panes.slice(0, visiblePaneCount(layout));
  const seen = new Set<string>();
  const keep = new Map<string, Set<string>>();
  for (const pane of panes) {
    const ids = new Set<string>();
    for (const t of pane.tabs) {
      if (!t.pinned) continue;
      ids.add(t.id);
      seen.add(normalizePathKey(t.path));
    }
    keep.set(pane.id, ids);
  }

  // The active pane wins over the others, and the active tab over its neighbours
  const ordered = [...panes].sort(
    (a, b) =>
      Number(b.id === group.activePaneId) - Number(a.id === group.activePaneId)
  );
  let removedCount = 0;
  for (const pane of ordered) {
    const ids = keep.get(pane.id)!;
    const active = pane.tabs.filter((t) => t.id === pane.activeTabId);
    for (const t of [...active, ...pane.tabs]) {
      if (ids.has(t.id)) continue;
      const key = normalizePathKey(t.path);
      if (seen.has(key)) continue;
      ids.add(t.id);
      seen.add(key);
    }
    // A pane is never left without tabs
    if (ids.size === 0) ids.add((active[0] ?? pane.tabs[0]).id);
    removedCount += pane.tabs.length - ids.size;
  }
  return { keep, removedCount };
}

const MAX_CLOSED_TABS = 30;

/** Puts tabs that were just closed in front. A folder is listed once, with its latest state. */
export function addClosedTabs(
  list: ClosedTabRecord[],
  closed: ClosedTabRecord[]
): ClosedTabRecord[] {
  const seen = new Set<string>();
  return [...closed, ...list]
    .filter(({ tab }) => {
      const key = normalizePathKey(tab.path);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_CLOSED_TABS);
}

export function addRecentPath(list: string[], path: string): string[] {
  if (isPcPath(path)) return list;
  const key = normalizePathKey(path);
  return [path, ...list.filter((p) => normalizePathKey(p) !== key)].slice(0, 24);
}

export function sortTabsPinnedFirst(tabs: TabState[]): TabState[] {
  const pinned = tabs.filter((t) => t.pinned);
  const unpinned = tabs.filter((t) => !t.pinned);
  return [...pinned, ...unpinned];
}

export function makeDefaultGroups(fallbackPath: string): TabGroupWorkspace[] {
  return [createWorkspaceGroup("Group1", fallbackPath)];
}

export function updateActiveGroup(
  groups: TabGroupWorkspace[],
  activeGroupId: string,
  updater: (g: TabGroupWorkspace) => TabGroupWorkspace
): TabGroupWorkspace[] {
  return groups.map((g) => (g.id === activeGroupId ? updater(g) : g));
}

export interface PersistedSessionV3 {
  version: 3;
  layout: SplitLayout;
  tabGroups: TabGroupWorkspace[];
  activeGroupId: string;
  favorites: FavoriteItem[];
  recentPaths?: string[];
  closedTabs?: ClosedTabRecord[];
  showHidden: boolean;
  showFolderSizes: boolean;
  showSizeBars?: boolean;
  showShellOverlays?: boolean;
  showTreePane: boolean;
  syncTreeWithPath?: boolean;
  showDetailsPane?: boolean;
  themeMode?: ThemeMode;
  listDensity?: ListDensity;
  splitRatioH?: number;
  splitRatioV?: number;
  colWidths?: ColumnWidths;
  sidebarWidth?: number;
  gesturesEnabled: boolean;
  gestureThreshold: number;
  gestures: GestureBinding[];
  customShortcuts?: Record<string, string>;
}

export function clampColWidths(raw?: Partial<ColumnWidths>): ColumnWidths {
  const clamp = (v: unknown, def: number, min: number, max: number) =>
    typeof v === "number" && Number.isFinite(v)
      ? Math.max(min, Math.min(max, Math.round(v)))
      : def;
  return {
    name: clamp(raw?.name, DEFAULT_COL_WIDTHS.name, 100, 600),
    size: clamp(raw?.size, DEFAULT_COL_WIDTHS.size, 56, 400),
    type: clamp(raw?.type, DEFAULT_COL_WIDTHS.type, 56, 400),
    modified: clamp(raw?.modified, DEFAULT_COL_WIDTHS.modified, 72, 400),
  };
}

type Loose<T> = { [K in keyof T]?: unknown };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | null {
  return allowed.includes(v as T) ? (v as T) : null;
}

function records(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}

export function clampNumber(v: unknown, def: number, min: number, max: number): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.max(min, Math.min(max, v))
    : def;
}

export function sanitizePaths(raw: unknown, limit: number): string[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((p): p is string => text(p) !== null)
    .slice(0, limit);
}

export function sanitizeFavorites(raw: unknown): FavoriteItem[] {
  const ids = new Set<string>();
  const out: FavoriteItem[] = [];
  for (const f of records(raw)) {
    const path = text(f.path);
    if (!path) continue;
    let id = text(f.id);
    if (!id || ids.has(id)) id = uid("fav");
    ids.add(id);
    out.push({ id, name: text(f.name) ?? getTabTitle(path), path });
  }
  return out;
}

export function sanitizeGestures(raw: unknown): GestureBinding[] {
  const out: GestureBinding[] = [];
  for (const g of records(raw)) {
    if (typeof g.pattern !== "string" || !/^[UDLR]{0,6}$/.test(g.pattern)) continue;
    if (typeof g.action !== "string" || !Object.hasOwn(GESTURE_ACTION_LABELS, g.action)) continue;
    out.push({ pattern: g.pattern, action: g.action as GestureActionId });
  }
  return out;
}

export function sanitizeShortcuts(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const out: Record<string, string> = {};
  for (const [action, combo] of Object.entries(raw)) {
    const value = text(combo);
    if (value && Object.hasOwn(DEFAULT_SHORTCUTS, action)) out[action] = value;
  }
  return out;
}

function sanitizeTab(raw: Loose<TabState>, fallbackPath: string, usedIds: Set<string>): TabState {
  const path = text(raw.path) ?? fallbackPath;
  const base = createTab(path);
  const id = text(raw.id);

  let history = sanitizePaths(raw.history, Infinity);
  let historyIndex = Math.round(
    clampNumber(raw.historyIndex, history.length - 1, 0, Math.max(0, history.length - 1))
  );
  // Back and forward start from the entry the index points at, so that has to be this folder
  if (normalizePathKey(history[historyIndex] ?? "") !== normalizePathKey(path)) {
    history = [path];
    historyIndex = 0;
  }

  const tab: TabState = {
    ...base,
    id: id && !usedIds.has(id) ? id : base.id,
    title: text(raw.title) ?? base.title,
    history,
    historyIndex,
    pinned: raw.pinned === true,
    sortField: oneOf(raw.sortField, ["name", "size", "type", "modified"]) ?? base.sortField,
    sortDir: oneOf(raw.sortDir, ["asc", "desc"]) ?? base.sortDir,
    sortExplicit: raw.sortExplicit === true,
    viewMode: oneOf(raw.viewMode, ["details", "medium", "large"]) ?? base.viewMode,
    groupBy: oneOf<GroupByMode>(raw.groupBy, ["auto", "date", "none"]) ?? undefined,
  };
  usedIds.add(tab.id);
  return tab;
}

export function sanitizeClosedTabs(raw: unknown): ClosedTabRecord[] {
  const ids = new Set<string>();
  const out: ClosedTabRecord[] = [];
  for (const r of records(raw)) {
    if (!isRecord(r.tab)) continue;
    const path = text(r.tab.path);
    if (!path) continue;
    out.push({ paneId: text(r.paneId) ?? "pane-1", tab: sanitizeTab(r.tab, path, ids) });
  }
  return addClosedTabs([], out);
}

/** Turns whatever is in the session file into groups the rest of the app can rely on. */
export function sanitizeHydratedGroups(
  rawGroups: unknown,
  fallbackPath: string,
  layout: SplitLayout
): TabGroupWorkspace[] {
  const groupIds = new Set<string>();
  return records(rawGroups).map((g: Loose<TabGroupWorkspace>, gi) => {
    const tabIds = new Set<string>();
    const paneIds = new Set<string>();
    const panes = records(g.panes)
      .slice(0, 4)
      .map((p: Loose<PaneState>): PaneState => {
        const tabs = records(p.tabs).map((t) => sanitizeTab(t, fallbackPath, tabIds));
        if (tabs.length === 0) tabs.push(createTab(fallbackPath));
        let id = text(p.id);
        for (let n = 1; !id || paneIds.has(id); n++) id = `pane-${n}`;
        paneIds.add(id);
        return {
          id,
          tabs: sortTabsPinnedFirst(tabs),
          activeTabId: (tabs.find((t) => t.id === p.activeTabId) ?? tabs[0]).id,
        };
      });
    for (let n = 1; panes.length < 4; n++) {
      const id = `pane-${n}`;
      if (!paneIds.has(id)) panes.push(createPane(id, fallbackPath));
    }

    let id = text(g.id);
    if (!id || groupIds.has(id)) id = uid("grp");
    groupIds.add(id);
    return withVisibleActivePane(
      {
        id,
        name: text(g.name) ?? `Group${gi + 1}`,
        color: text(g.color) ?? undefined,
        panes,
        activePaneId: text(g.activePaneId) ?? "",
      },
      layout
    );
  });
}
