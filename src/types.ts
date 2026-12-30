export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  isHidden: boolean;
  isSystem: boolean;
  isSymlink: boolean;
  isCloudOnly: boolean;
  size: number;
  modifiedMs: number;
  createdMs: number;
  extension: string;
}

export interface DirListingResult {
  path: string;
  parent: string | null;
  entries: FileEntry[];
  elapsedMs: number;
}

export interface SubfolderEntry {
  name: string;
  path: string;
}

export interface DriveInfo {
  letter: string;
  path: string;
  label: string;
  driveType: string;
  totalBytes: number;
  freeBytes: number;
}

export interface QuickAccessItem {
  name: string;
  path: string;
  kind: string;
}

export interface ShellTypeInfo {
  smallIcon: string | null;
  largeIcon: string | null;
  typeName: string;
}

export interface ItemOverlayResult {
  iconUrl?: string | null;
  overlayUrl?: string | null;
}

export interface FolderSizeEvent {
  paneId: string;
  requestId: number;
  path: string;
  size: number;
  fileCount: number;
  dirCount: number;
  cached: boolean;
}

export interface OpResult {
  /** False if a transfer stopped halfway; `affected` and `pairs` list what was finished. */
  ok: boolean;
  message: string;
  affected: string[];
  pairs?: [string, string][];
  hadOverwrite?: boolean;
}

export interface DropInspection {
  ctrl: boolean;
  shift: boolean;
  dirs: string[];
}

export interface ClipboardFilesResult {
  mode: "copy" | "cut";
  paths: string[];
}

export interface ConflictItem {
  name: string;
  srcPath: string;
  dstPath: string;
  isDir: boolean;
  srcSize: number;
  dstSize: number;
  srcModifiedMs: number;
  dstModifiedMs: number;
}

export type ConflictPolicy = "overwrite" | "skip" | "rename" | "overwrite_newer";

export interface ConflictResolution {
  policy: ConflictPolicy;
  itemPolicies?: Record<string, ConflictPolicy>;
}

export interface ConflictPromptState {
  sources: string[];
  destDir: string;
  isMove: boolean;
  conflicts: ConflictItem[];
  resolve: (resolution: ConflictResolution | null) => void;
}

export interface TransferProgressEvent {
  jobId: string;
  isMove: boolean;
  currentFile: string;
  doneBytes: number;
  totalBytes: number;
  doneFiles: number;
  totalFiles: number;
  speedBps: number;
  status: "queued" | "running" | "paused" | "done" | "cancelled" | "error";
}

export interface ZipEntryInfo {
  name: string;
  isDir: boolean;
  size: number;
  compressedSize: number;
  modified: string;
}

export interface FilePreviewResult {
  kind: "text" | "binary" | "too_large";
  text: string | null;
  totalBytes: number;
  truncated: boolean;
  lineCount: number;
}

export interface ImageMetadataResult {
  width: number;
  height: number;
  format: string;
  cameraMake?: string | null;
  cameraModel?: string | null;
  dateTaken?: string | null;
  iso?: number | null;
  fNumber?: string | null;
  exposureTime?: string | null;
  focalLength?: string | null;
}

export type ShortcutActionId =
  | "commandPalette"
  | "operationHistory"
  | "focusAddress"
  | "toggleDetails"
  | "focusNextPane"
  | "newTab"
  | "closeTab"
  | "reopenTab"
  | "newFolder"
  | "quickPreview"
  | "sendCopyOtherPane"
  | "sendMoveOtherPane";

export interface SearchBatchEvent {
  paneId: string;
  searchId: number;
  entries: FileEntry[];
  scannedDirs: number;
  done: boolean;
  truncated: boolean;
}

export interface ColumnWidths {
  name: number;
  size: number;
  type: number;
  modified: number;
}

export type InternalDragSession =
  | {
      kind: "files";
      paths: string[];
      dirs: string[];
      fromDir: string;
      startX: number;
      startY: number;
      curX: number;
      curY: number;
      isCopy: boolean;
      active: boolean;
      pointerId?: number;
      nativeStarted?: boolean;
    }
  | {
      kind: "tab";
      paneId: string;
      tabId: string;
      title: string;
      startX: number;
      startY: number;
      curX: number;
      curY: number;
      active: boolean;
    };

export type FileOperationKind =
  | "rename"
  | "move"
  | "copy"
  | "create_folder"
  | "create_file"
  | "delete_trash";

export interface FileOperationRecord {
  id: string;
  kind: FileOperationKind;
  label: string;
  detail: string;
  timestampMs: number;
  pairs?: [string, string][];
  paths?: string[];
  sources?: string[];
  destDir?: string;
  parentDir?: string;
  itemName?: string;
}

export interface OperationLogEntry {
  id: string;
  timestampMs: number;
  action: "exec" | "undo" | "redo";
  kind: FileOperationKind;
  label: string;
  detail: string;
}

export type SortField = "name" | "size" | "type" | "modified";
export type SortDirection = "asc" | "desc";
export type SplitLayout = "1" | "2h" | "2v" | "4";
export type ViewMode = "details" | "medium" | "large";
export type ThemeMode = "light" | "dark" | "system";
export type ListDensity = "comfortable" | "compact";

export interface FolderSizeSummary {
  size: number;
  fileCount: number;
  dirCount: number;
}

export type GroupByMode = "auto" | "date" | "none";

export interface TabState {
  id: string;
  path: string;
  title: string;
  history: string[];
  historyIndex: number;
  pinned: boolean;
  sortField: SortField;
  sortDir: SortDirection;
  /** The user picked this order. Otherwise date-grouped folders list the newest items first. */
  sortExplicit?: boolean;
  viewMode: ViewMode;
  groupBy?: GroupByMode;
  filterQuery: string;
  recursiveSearch?: boolean;
}

export interface PaneState {
  id: string;
  tabs: TabState[];
  activeTabId: string;
}

/** Tablacus-style workspace tab group (Group1, Group2, Group3...) */
export interface TabGroupWorkspace {
  id: string;
  name: string;
  color?: string;
  panes: PaneState[];
  activePaneId: string;
}

export interface FavoriteItem {
  id: string;
  name: string;
  path: string;
}

export interface ClosedTabRecord {
  paneId: string;
  tab: TabState;
}

export type GestureActionId =
  | "nav.back"
  | "nav.forward"
  | "nav.up"
  | "nav.refresh"
  | "tab.new"
  | "tab.close"
  | "tab.reopen"
  | "tab.next"
  | "tab.prev"
  | "tab.pin"
  | "tab.dedupPane"
  | "tab.dedupAll"
  | "view.toggleFolderSize"
  | "view.toggleHidden"
  | "layout.cycle";

export interface GestureBinding {
  pattern: string;
  action: GestureActionId;
}

export interface ClipboardState {
  mode: "copy" | "cut";
  paths: string[];
}

export interface ToastMessage {
  id: string;
  text: string;
  kind: "info" | "success" | "error";
}

export type PaneCommandType =
  | "newFolder"
  | "newFile"
  | "copy"
  | "cut"
  | "paste"
  | "rename"
  | "batchRename"
  | "delete"
  | "deletePermanent"
  | "selectAll"
  | "openSelected"
  | "openExplorer"
  | "openTerminal"
  | "properties"
  | "quickPreview"
  | "sendToOtherPaneCopy"
  | "sendToOtherPaneMove"
  | "extractZip"
  | "viewZip";

export interface PaneCommandEvent {
  seq: number;
  paneId: string;
  type: PaneCommandType;
}

export interface PaneStatusSummary {
  totalItems: number;
  filteredTotal?: number;
  selectedCount: number;
  selectedBytes: number;
  calculatingCount: number;
  parentPath: string | null;
}

export interface PaneSelectionDetail {
  entries: FileEntry[];
  folderSizes: Record<string, FolderSizeSummary>;
}

export interface QuickPreviewState {
  entries: FileEntry[];
  index: number;
}
