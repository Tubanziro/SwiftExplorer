import { api } from "../../api";
import type {
  ColumnWidths,
  ListDensity,
  SplitLayout,
  ThemeMode,
} from "../../types";
import { DEFAULT_SHORTCUTS, uid } from "../../utils";
import {
  clampColWidths,
  clampNumber,
  DEFAULT_COL_WIDTHS,
  DEFAULT_GESTURES,
  DEFAULT_SIDEBAR_WIDTH,
  makeDefaultGroups,
  type PersistedSessionV3,
  sanitizeClosedTabs,
  sanitizeFavorites,
  sanitizeGestures,
  sanitizeHydratedGroups,
  sanitizePaths,
  sanitizeShortcuts,
} from "../sessionHelpers";
import type { ExplorerSlice, ExplorerStore } from "./types";

type SettingsSliceKeys =
  | "showHidden"
  | "showFolderSizes"
  | "showSizeBars"
  | "showShellOverlays"
  | "showTreePane"
  | "syncTreeWithPath"
  | "showDetailsPane"
  | "themeMode"
  | "resolvedTheme"
  | "listDensity"
  | "splitRatioH"
  | "splitRatioV"
  | "colWidths"
  | "sidebarWidth"
  | "gesturesEnabled"
  | "gestureThreshold"
  | "gestures"
  | "customShortcuts"
  | "settingsOpen"
  | "commandPaletteOpen"
  | "commandPaletteTab"
  | "downloadsPath"
  | "drives"
  | "largePathIcons"
  | "toasts"
  | "shellTypes"
  | "quickPreview"
  | "batchRenameEntries"
  | "zipViewerPath"
  | "internalDrag"
  | "nativeDragActive"
  | "hydrateSession"
  | "exportSessionJson"
  | "setSplitRatioH"
  | "setSplitRatioV"
  | "setColWidths"
  | "setSidebarWidth"
  | "openQuickPreview"
  | "stepQuickPreview"
  | "closeQuickPreview"
  | "setBatchRenameEntries"
  | "setZipViewerPath"
  | "setInternalDrag"
  | "setNativeDragActive"
  | "setDownloadsPath"
  | "setDrives"
  | "refreshDrives"
  | "setLargePathIcons"
  | "toggleHidden"
  | "toggleFolderSizes"
  | "toggleSizeBars"
  | "toggleShellOverlays"
  | "toggleTreePane"
  | "toggleSyncTreeWithPath"
  | "toggleDetailsPane"
  | "setThemeMode"
  | "setResolvedTheme"
  | "setListDensity"
  | "setGesturesEnabled"
  | "setGestureThreshold"
  | "setGestures"
  | "resetGestures"
  | "setCustomShortcut"
  | "resetCustomShortcuts"
  | "getShortcut"
  | "setSettingsOpen"
  | "setCommandPaletteOpen"
  | "setCommandPaletteTab"
  | "mergeShellTypes"
  | "pushToast"
  | "dismissToast";

export const createSettingsSlice: ExplorerSlice<Pick<ExplorerStore, SettingsSliceKeys>> = (
  set,
  get
) => ({
  showHidden: false,
  showFolderSizes: true,
  showSizeBars: true,
  showShellOverlays: true,
  showTreePane: true,
  syncTreeWithPath: true,
  showDetailsPane: false,
  themeMode: "light",
  resolvedTheme: "light",
  listDensity: "comfortable",
  splitRatioH: 0.5,
  splitRatioV: 0.5,
  colWidths: DEFAULT_COL_WIDTHS,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  gesturesEnabled: true,
  gestureThreshold: 26,
  gestures: DEFAULT_GESTURES,
  customShortcuts: {},
  settingsOpen: false,
  commandPaletteOpen: false,
  commandPaletteTab: "all",
  downloadsPath: null,
  drives: [],
  largePathIcons: {},
  toasts: [],
  shellTypes: {},
  quickPreview: null,
  batchRenameEntries: null,
  zipViewerPath: null,
  internalDrag: null,
  nativeDragActive: false,

  hydrateSession: (rawJson, fallbackPath) => {
    let parsed: { [K in keyof PersistedSessionV3]?: unknown } | null = null;
    try {
      parsed = rawJson ? JSON.parse(rawJson) : null;
    } catch {
      // Unreadable: start from the defaults (the backend keeps a copy of the file)
    }

    const layout: SplitLayout =
      (["1", "2h", "2v", "4"] as const).find((l) => l === parsed?.layout) ?? "2h";
    const tabGroups =
      parsed?.version === 3
        ? sanitizeHydratedGroups(parsed.tabGroups, fallbackPath, layout)
        : [];
    if (!parsed || tabGroups.length === 0) {
      const defaults = makeDefaultGroups(fallbackPath);
      set({ tabGroups: defaults, activeGroupId: defaults[0].id, layout: "2h" });
      return;
    }

    const flag = (v: unknown, def: boolean) => (typeof v === "boolean" ? v : def);
    const themeMode: ThemeMode =
      (["light", "dark", "system"] as const).find((t) => t === parsed.themeMode) ?? "light";
    const listDensity: ListDensity =
      parsed.listDensity === "compact" ? "compact" : "comfortable";
    const gestures = sanitizeGestures(parsed.gestures);

    set({
      layout,
      tabGroups,
      activeGroupId: (
        tabGroups.find((g) => g.id === parsed.activeGroupId) ?? tabGroups[0]
      ).id,
      favorites: sanitizeFavorites(parsed.favorites),
      recentPaths: sanitizePaths(parsed.recentPaths, 24),
      closedTabs: sanitizeClosedTabs(parsed.closedTabs),
      showHidden: flag(parsed.showHidden, false),
      showFolderSizes: flag(parsed.showFolderSizes, true),
      showSizeBars: flag(parsed.showSizeBars, true),
      showShellOverlays: flag(parsed.showShellOverlays, true),
      showTreePane: flag(parsed.showTreePane, true),
      syncTreeWithPath: flag(parsed.syncTreeWithPath, true),
      showDetailsPane: flag(parsed.showDetailsPane, false),
      themeMode,
      listDensity,
      splitRatioH: clampNumber(parsed.splitRatioH, 0.5, 0.2, 0.8),
      splitRatioV: clampNumber(parsed.splitRatioV, 0.5, 0.2, 0.8),
      colWidths: clampColWidths(
        (parsed.colWidths as Partial<ColumnWidths> | null) ?? undefined
      ),
      sidebarWidth: Math.round(
        clampNumber(parsed.sidebarWidth, DEFAULT_SIDEBAR_WIDTH, 160, 420)
      ),
      gesturesEnabled: flag(parsed.gesturesEnabled, true),
      gestureThreshold: clampNumber(parsed.gestureThreshold, 26, 12, 80),
      gestures: gestures.length > 0 ? gestures : DEFAULT_GESTURES,
      customShortcuts: sanitizeShortcuts(parsed.customShortcuts),
    });
  },

  exportSessionJson: () => {
    const s = get();
    const data: PersistedSessionV3 = {
      version: 3,
      layout: s.layout,
      tabGroups: s.tabGroups,
      activeGroupId: s.activeGroupId,
      favorites: s.favorites,
      recentPaths: s.recentPaths,
      closedTabs: s.closedTabs,
      showHidden: s.showHidden,
      showFolderSizes: s.showFolderSizes,
      showSizeBars: s.showSizeBars,
      showShellOverlays: s.showShellOverlays,
      showTreePane: s.showTreePane,
      syncTreeWithPath: s.syncTreeWithPath,
      showDetailsPane: s.showDetailsPane,
      themeMode: s.themeMode,
      listDensity: s.listDensity,
      splitRatioH: s.splitRatioH,
      splitRatioV: s.splitRatioV,
      colWidths: s.colWidths,
      sidebarWidth: s.sidebarWidth,
      gesturesEnabled: s.gesturesEnabled,
      gestureThreshold: s.gestureThreshold,
      gestures: s.gestures,
      customShortcuts: s.customShortcuts,
    };
    return JSON.stringify(data, null, 2);
  },

  setSplitRatioH: (ratio) =>
    set({ splitRatioH: Math.max(0.2, Math.min(0.8, ratio)) }),

  setSplitRatioV: (ratio) =>
    set({ splitRatioV: Math.max(0.2, Math.min(0.8, ratio)) }),

  setColWidths: (colWidths) => set({ colWidths: clampColWidths(colWidths) }),

  setSidebarWidth: (width) =>
    set({ sidebarWidth: Math.max(160, Math.min(420, Math.round(width))) }),

  openQuickPreview: (entries, index) => {
    if (entries.length === 0) return;
    const safeIdx = Math.max(0, Math.min(entries.length - 1, index));
    set({ quickPreview: { entries, index: safeIdx } });
  },

  stepQuickPreview: (delta) => {
    set((s) => {
      if (!s.quickPreview || s.quickPreview.entries.length === 0) return s;
      const len = s.quickPreview.entries.length;
      const nextIdx = (s.quickPreview.index + delta + len) % len;
      return { quickPreview: { ...s.quickPreview, index: nextIdx } };
    });
  },

  closeQuickPreview: () => set({ quickPreview: null }),

  setBatchRenameEntries: (batchRenameEntries) => set({ batchRenameEntries }),
  setZipViewerPath: (zipViewerPath) => set({ zipViewerPath }),
  setInternalDrag: (internalDrag) => set({ internalDrag }),
  setNativeDragActive: (nativeDragActive) => set({ nativeDragActive }),

  setDownloadsPath: (downloadsPath) => set({ downloadsPath }),
  setDrives: (drives) => set({ drives }),
  refreshDrives: async () => {
    try {
      const next = await api.getDrives();
      if (Array.isArray(next) && next.length > 0) {
        set({ drives: next });
      }
    } catch {
      // ignore
    }
  },
  setLargePathIcons: (largePathIcons) => set({ largePathIcons }),

  toggleHidden: () => set((s) => ({ showHidden: !s.showHidden })),
  toggleFolderSizes: () => set((s) => ({ showFolderSizes: !s.showFolderSizes })),
  toggleSizeBars: () => set((s) => ({ showSizeBars: !s.showSizeBars })),
  toggleShellOverlays: () =>
    set((s) => ({ showShellOverlays: !s.showShellOverlays })),
  toggleTreePane: () => set((s) => ({ showTreePane: !s.showTreePane })),
  toggleSyncTreeWithPath: () =>
    set((s) => ({ syncTreeWithPath: !s.syncTreeWithPath })),
  toggleDetailsPane: () => set((s) => ({ showDetailsPane: !s.showDetailsPane })),
  setThemeMode: (themeMode) => set({ themeMode }),
  setResolvedTheme: (resolvedTheme) => set({ resolvedTheme }),
  setListDensity: (listDensity) => set({ listDensity }),
  setGesturesEnabled: (enabled) => set({ gesturesEnabled: enabled }),
  setGestureThreshold: (px) =>
    set({ gestureThreshold: Math.max(12, Math.min(80, px)) }),
  setGestures: (gestures) => set({ gestures }),
  resetGestures: () => set({ gestures: DEFAULT_GESTURES }),
  setCustomShortcut: (action, combo) =>
    set((s) => ({
      customShortcuts: { ...s.customShortcuts, [action]: combo },
    })),
  resetCustomShortcuts: () => set({ customShortcuts: {} }),
  getShortcut: (action) => get().customShortcuts[action] || DEFAULT_SHORTCUTS[action],
  setSettingsOpen: (open) => set({ settingsOpen: open }),
  setCommandPaletteOpen: (open, tab) =>
    set((s) => ({
      commandPaletteOpen: open,
      commandPaletteTab: tab ?? (open ? "all" : s.commandPaletteTab),
    })),
  setCommandPaletteTab: (commandPaletteTab) => set({ commandPaletteTab }),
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
});
