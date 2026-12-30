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
  ok: boolean;
  message: string;
  affected: string[];
}

export type SortField = "name" | "size" | "type" | "modified";
export type SortDirection = "asc" | "desc";
export type SplitLayout = "1" | "2h" | "2v" | "4";
export type ViewMode = "details" | "medium" | "large";

export interface TabState {
  id: string;
  path: string;
  title: string;
  history: string[];
  historyIndex: number;
  pinned: boolean;
  sortField: SortField;
  sortDir: SortDirection;
  viewMode: ViewMode;
  filterQuery: string;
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
  panes: PaneState[];
  activePaneId: string;
}

export interface FavoriteItem {
  id: string;
  name: string;
  path: string;
}

export interface ClosedTabRecord {
  groupId: string;
  paneId: string;
  path: string;
  title: string;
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
  | "delete"
  | "deletePermanent"
  | "selectAll"
  | "openSelected"
  | "openExplorer"
  | "openTerminal"
  | "properties";

export interface PaneCommandEvent {
  seq: number;
  paneId: string;
  type: PaneCommandType;
}

export interface PaneStatusSummary {
  totalItems: number;
  selectedCount: number;
  selectedBytes: number;
  calculatingCount: number;
  parentPath: string | null;
}
