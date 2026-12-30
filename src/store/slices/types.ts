import type { StateCreator } from "zustand";
import type { UndoRedoBusy } from "../../models/undoRedo";
import type {
  ClipboardState,
  ClosedTabRecord,
  ColumnWidths,
  ConflictPromptState,
  ConflictResolution,
  DriveInfo,
  FavoriteItem,
  FileEntry,
  FileOperationRecord,
  GestureBinding,
  GroupByMode,
  InternalDragSession,
  ListDensity,
  OperationLogEntry,
  PaneCommandEvent,
  PaneCommandType,
  PaneSelectionDetail,
  PaneStatusSummary,
  QuickPreviewState,
  ShellTypeInfo,
  ShortcutActionId,
  SortDirection,
  SortField,
  SplitLayout,
  TabGroupWorkspace,
  TabState,
  ThemeMode,
  ToastMessage,
  TransferProgressEvent,
  ViewMode,
} from "../../types";

export interface ExplorerStore {
  layout: SplitLayout;
  tabGroups: TabGroupWorkspace[];
  activeGroupId: string;
  favorites: FavoriteItem[];
  recentPaths: string[];
  closedTabs: ClosedTabRecord[];
  clipboard: ClipboardState | null;
  showHidden: boolean;
  showFolderSizes: boolean;
  showSizeBars: boolean;
  showShellOverlays: boolean;
  showTreePane: boolean;
  syncTreeWithPath: boolean;
  showDetailsPane: boolean;
  themeMode: ThemeMode;
  resolvedTheme: "light" | "dark";
  listDensity: ListDensity;
  splitRatioH: number;
  splitRatioV: number;
  colWidths: ColumnWidths;
  sidebarWidth: number;
  gesturesEnabled: boolean;
  gestureThreshold: number;
  gestures: GestureBinding[];
  customShortcuts: Record<string, string>;
  settingsOpen: boolean;
  commandPaletteOpen: boolean;
  commandPaletteTab: "all" | "history";
  addressFocusSeq: number;
  sidebarRefreshSeq: number;
  lastSidebarChangedDir: string | null;
  downloadsPath: string | null;
  drives: DriveInfo[];
  largePathIcons: Record<string, string>;
  undoStack: FileOperationRecord[];
  redoStack: FileOperationRecord[];
  operationLog: OperationLogEntry[];
  undoRedoBusy: boolean;
  undoRedoPhase: UndoRedoBusy;
  toasts: ToastMessage[];
  refreshCounters: Record<string, number>;
  shellTypes: Record<string, ShellTypeInfo>;
  paneSelections: Record<string, string[]>;
  paneSelectionDetails: Record<string, PaneSelectionDetail>;
  paneStatuses: Record<string, PaneStatusSummary>;
  pendingCommand: PaneCommandEvent | null;

  // Modals, Transfers & Internal Drag
  quickPreview: QuickPreviewState | null;
  batchRenameEntries: FileEntry[] | null;
  zipViewerPath: string | null;
  transferJobs: Record<string, TransferProgressEvent>;
  conflictPrompt: ConflictPromptState | null;
  internalDrag: InternalDragSession | null;
  nativeDragActive: boolean;

  // Helpers
  getActiveGroup: () => TabGroupWorkspace;

  // Session
  hydrateSession: (rawJson: string | null, fallbackPath: string) => void;
  exportSessionJson: () => string;

  // Tablacus Tab Groups
  setActiveGroup: (groupId: string) => void;
  addTabGroup: (name?: string, fallbackPath?: string) => void;
  renameTabGroup: (groupId: string, name: string) => void;
  setTabGroupColor: (groupId: string, color?: string) => void;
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
  setSplitRatioH: (ratio: number) => void;
  setSplitRatioV: (ratio: number) => void;
  setColWidths: (widths: ColumnWidths) => void;
  setSidebarWidth: (width: number) => void;
  setActivePane: (paneId: string) => void;
  cycleActivePane: (delta?: number) => void;
  focusPaneByIndex: (index: number) => void;
  swapPanes: () => void;
  triggerPaneRefresh: (paneId?: string) => void;
  triggerDirRefresh: (dirPath: string) => void;
  setPaneSelection: (paneId: string, paths: string[]) => void;
  setPaneSelectionDetail: (paneId: string, detail: PaneSelectionDetail) => void;
  setPaneStatus: (paneId: string, status: PaneStatusSummary) => void;
  dispatchPaneCommand: (type: PaneCommandType, paneId?: string) => void;
  /** Must be called when a command starts, or the pane would run it again on its next mount. */
  consumePaneCommand: (seq: number) => void;
  requestAddressFocus: () => void;

  // Tabs inside current group
  openTab: (paneId: string, path: string, opts?: { activate?: boolean }) => void;
  duplicateTab: (paneId: string, tabId: string, targetPaneId?: string) => void;
  closeTab: (paneId: string, tabId: string, forcePinned?: boolean) => void;
  /** Restores the tab that was closed last, or the given one of `closedTabs`. */
  reopenClosedTab: (paneId?: string, closedTabId?: string) => void;
  clearClosedTabs: () => void;
  /**
   * Turns a navigation that just happened into a new tab: `before` gets its old state back, and
   * `path` opens in a tab of its own.
   */
  moveNavigationToNewTab: (paneId: string, before: TabState, path: string) => void;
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
  jumpHistory: (paneId: string, index: number) => void;
  setTabSort: (paneId: string, field: SortField, dir?: SortDirection) => void;
  setTabViewMode: (paneId: string, mode: ViewMode) => void;
  setTabGroupBy: (paneId: string, groupBy: GroupByMode) => void;
  setTabFilter: (paneId: string, query: string) => void;
  setTabRecursiveSearch: (paneId: string, enabled: boolean) => void;

  // Clipboard & Transfer with conflict resolution + progress
  copyOrCutToClipboard: (paths: string[], mode: "copy" | "cut") => Promise<void>;
  executeTransfer: (
    sources: string[],
    destDir: string,
    isMove: boolean
  ) => Promise<boolean>;
  upsertTransferJob: (ev: TransferProgressEvent) => void;
  dismissTransferJob: (jobId: string) => void;
  resolveConflictPrompt: (resolution: ConflictResolution | null) => void;

  // Modals & Drag
  openQuickPreview: (entries: FileEntry[], index: number) => void;
  stepQuickPreview: (delta: number) => void;
  closeQuickPreview: () => void;
  setBatchRenameEntries: (entries: FileEntry[] | null) => void;
  setZipViewerPath: (path: string | null) => void;
  setInternalDrag: (session: InternalDragSession | null) => void;
  setNativeDragActive: (active: boolean) => void;

  // Undo / Redo & Operation History
  recordOperation: (
    op: Omit<FileOperationRecord, "id" | "timestampMs">
  ) => void;
  undoOperation: () => Promise<void>;
  redoOperation: () => Promise<void>;
  /** For changes that cannot be undone themselves but make redoing older ones unsafe. */
  discardRedo: () => void;
  clearOperationHistory: () => void;

  // System metadata
  setDownloadsPath: (path: string | null) => void;
  setDrives: (drives: DriveInfo[]) => void;
  refreshDrives: () => Promise<void>;
  setLargePathIcons: (icons: Record<string, string>) => void;

  // View & Settings
  toggleHidden: () => void;
  toggleFolderSizes: () => void;
  toggleSizeBars: () => void;
  toggleShellOverlays: () => void;
  toggleTreePane: () => void;
  toggleSyncTreeWithPath: () => void;
  toggleDetailsPane: () => void;
  setThemeMode: (mode: ThemeMode) => void;
  setResolvedTheme: (theme: "light" | "dark") => void;
  setListDensity: (density: ListDensity) => void;
  setGesturesEnabled: (enabled: boolean) => void;
  setGestureThreshold: (px: number) => void;
  setGestures: (gestures: GestureBinding[]) => void;
  resetGestures: () => void;
  setCustomShortcut: (action: ShortcutActionId, combo: string) => void;
  resetCustomShortcuts: () => void;
  getShortcut: (action: ShortcutActionId) => string;
  setSettingsOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean, tab?: "all" | "history") => void;
  setCommandPaletteTab: (tab: "all" | "history") => void;
  setClipboard: (clip: ClipboardState | null) => void;
  mergeShellTypes: (types: Record<string, ShellTypeInfo>) => void;

  pushToast: (text: string, kind?: "info" | "success" | "error") => void;
  dismissToast: (id: string) => void;
}

export type ExplorerSlice<T> = StateCreator<ExplorerStore, [], [], T>;
