import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ClipboardFilesResult,
  ConflictItem,
  ConflictPolicy,
  DirListingResult,
  DriveInfo,
  DropInspection,
  FilePreviewResult,
  FolderSizeEvent,
  ImageMetadataResult,
  ItemOverlayResult,
  OpResult,
  QuickAccessItem,
  SearchBatchEvent,
  ShellTypeInfo,
  SubfolderEntry,
  TransferProgressEvent,
  ZipEntryInfo,
} from "./types";

export const api = {
  getFileSrc(path: string): string {
    return convertFileSrc(path);
  },
  getThumbnailUrl(path: string, modifiedMs: number, size: number): string {
    return `http://swiftexplorer-thumb.localhost/thumb?path=${encodeURIComponent(
      path
    )}&mtime=${modifiedMs}&size=${size}`;
  },
  getSystemTheme(): Promise<"light" | "dark"> {
    return invoke("get_system_theme");
  },
  listDirectory(path: string, showHidden: boolean): Promise<DirListingResult> {
    return invoke("list_directory", { path, showHidden });
  },
  listSubfolders(path: string, showHidden: boolean): Promise<SubfolderEntry[]> {
    return invoke("list_subfolders", { path, showHidden });
  },
  getDrives(): Promise<DriveInfo[]> {
    return invoke("get_drives");
  },
  getQuickAccess(): Promise<QuickAccessItem[]> {
    return invoke("get_quick_access");
  },
  requestFolderSizes(
    paneId: string,
    requestId: number,
    folderPaths: string[],
    forceRecalc: boolean
  ): Promise<void> {
    return invoke("request_folder_sizes", {
      paneId,
      requestId,
      folderPaths,
      forceRecalc,
    });
  },
  cancelFolderSizes(paneId: string): Promise<void> {
    return invoke("cancel_folder_sizes", { paneId });
  },
  invalidateFolderSizes(paths: string[]): Promise<void> {
    return invoke("invalidate_folder_sizes", { paths });
  },
  setWatchedDirs(paths: string[]): Promise<void> {
    return invoke("set_watched_dirs", { paths });
  },
  getShellTypes(extensions: string[]): Promise<Record<string, ShellTypeInfo>> {
    return invoke("get_shell_types", { extensions });
  },
  getPathIcons(paths: string[]): Promise<Record<string, string>> {
    return invoke("get_path_icons", { paths });
  },
  getLargePathIcons(paths: string[]): Promise<Record<string, string>> {
    return invoke("get_large_path_icons", { paths });
  },
  getThumbnails(
    items: [string, number][],
    size: number
  ): Promise<Record<string, string>> {
    return invoke("get_thumbnails", { items, size });
  },
  getItemOverlays(
    paths: string[],
    large: boolean,
    paneId?: string,
    generation?: number
  ): Promise<Record<string, ItemOverlayResult>> {
    return invoke("get_item_overlays", { paths, large, paneId, generation });
  },
  cancelOverlays(paneId: string, generation: number): Promise<void> {
    return invoke("cancel_overlays", { paneId, generation });
  },
  invalidateOverlays(paths: string[]): Promise<void> {
    return invoke("invalidate_overlays", { paths });
  },
  openPath(path: string): Promise<void> {
    return invoke("open_path", { path });
  },
  openInWindowsExplorer(path: string): Promise<void> {
    return invoke("open_in_windows_explorer", { path });
  },
  openTerminal(dirPath: string): Promise<void> {
    return invoke("open_terminal", { dirPath });
  },
  showProperties(path: string): Promise<void> {
    return invoke("show_properties", { path });
  },
  showShellContextMenu(
    paths: string[],
    isBackground: boolean,
    extended: boolean
  ): Promise<string | null> {
    return invoke("show_shell_context_menu", { paths, isBackground, extended });
  },
  createFolder(parent: string, name: string): Promise<OpResult> {
    return invoke("create_folder", { parent, name });
  },
  createFile(parent: string, name: string): Promise<OpResult> {
    return invoke("create_file", { parent, name });
  },
  renameItem(path: string, newName: string): Promise<OpResult> {
    return invoke("rename_item", { path, newName });
  },
  deleteItems(paths: string[], permanent: boolean): Promise<OpResult> {
    return invoke("delete_items", { paths, permanent });
  },
  copyOrMoveItems(
    sources: string[],
    destDir: string,
    isMove: boolean
  ): Promise<OpResult> {
    return invoke("copy_or_move_items", { sources, destDir, isMove });
  },
  checkTransferConflicts(
    sources: string[],
    destDir: string
  ): Promise<ConflictItem[]> {
    return invoke("check_transfer_conflicts", { sources, destDir });
  },
  startFileTransfer(
    jobId: string,
    sources: string[],
    destDir: string,
    isMove: boolean,
    conflictPolicy: ConflictPolicy,
    itemPolicies?: Record<string, ConflictPolicy>
  ): Promise<OpResult> {
    return invoke("start_file_transfer", {
      jobId,
      sources,
      destDir,
      isMove,
      conflictPolicy,
      itemPolicies: itemPolicies ?? null,
    });
  },
  cancelFileTransfer(jobId: string): Promise<void> {
    return invoke("cancel_file_transfer", { jobId });
  },
  pauseFileTransfer(jobId: string): Promise<void> {
    return invoke("pause_file_transfer", { jobId });
  },
  resumeFileTransfer(jobId: string): Promise<void> {
    return invoke("resume_file_transfer", { jobId });
  },
  moveExactPairs(pairs: [string, string][]): Promise<OpResult> {
    return invoke("move_exact_pairs", { pairs });
  },
  restoreFromTrash(paths: string[]): Promise<OpResult> {
    return invoke("restore_from_trash", { paths });
  },
  setClipboardFiles(paths: string[], isCut: boolean): Promise<void> {
    return invoke("set_clipboard_files", { paths, isCut });
  },
  getClipboardFiles(): Promise<ClipboardFilesResult | null> {
    return invoke("get_clipboard_files");
  },
  clearClipboardIfCut(): Promise<void> {
    return invoke("clear_clipboard_if_cut");
  },
  inspectDrop(paths: string[]): Promise<DropInspection> {
    return invoke("inspect_drop", { paths });
  },
  startNativeDrag(paths: string[]): Promise<string> {
    return invoke("start_native_drag", { paths });
  },
  listZipEntries(zipPath: string): Promise<ZipEntryInfo[]> {
    return invoke("list_zip_entries", { zipPath });
  },
  /** With `intoNewFolder` an existing `destDir` is left alone and a free name is used instead. */
  extractZip(zipPath: string, destDir: string, intoNewFolder: boolean): Promise<OpResult> {
    return invoke("extract_zip", { zipPath, destDir, intoNewFolder });
  },
  extractZipItemsToDir(
    virtualPaths: string[],
    destDir: string,
    uniqueIfExists = true
  ): Promise<OpResult> {
    return invoke("extract_zip_items_to_dir", {
      virtualPaths,
      destDir,
      uniqueIfExists,
    });
  },
  extractZipItemsToTemp(virtualPaths: string[]): Promise<string[]> {
    return invoke("extract_zip_items_to_temp", { virtualPaths });
  },
  readFilePreview(path: string, maxBytes?: number): Promise<FilePreviewResult> {
    return invoke("read_file_preview", { path, maxBytes });
  },
  readImageMetadata(path: string): Promise<ImageMetadataResult | null> {
    return invoke("read_image_metadata", { path });
  },
  startRecursiveSearch(
    paneId: string,
    searchId: number,
    rootDir: string,
    query: string,
    showHidden: boolean
  ): Promise<void> {
    return invoke("start_recursive_search", {
      paneId,
      searchId,
      rootDir,
      query,
      showHidden,
    });
  },
  cancelRecursiveSearch(paneId: string): Promise<void> {
    return invoke("cancel_recursive_search", { paneId });
  },
  loadSession(): Promise<string | null> {
    return invoke("load_session");
  },
  saveSession(json: string): Promise<void> {
    return invoke("save_session", { json });
  },
  onFolderSizeUpdate(
    handler: (ev: FolderSizeEvent) => void
  ): Promise<UnlistenFn> {
    return listen<FolderSizeEvent>("folder-size-update", (e) =>
      handler(e.payload)
    );
  },
  onDirChanged(handler: (dirPath: string) => void): Promise<UnlistenFn> {
    return listen<string>("dir-changed", (e) => handler(e.payload));
  },
  onTransferProgress(
    handler: (ev: TransferProgressEvent) => void
  ): Promise<UnlistenFn> {
    return listen<TransferProgressEvent>("file-transfer-progress", (e) =>
      handler(e.payload)
    );
  },
  onSearchBatch(
    handler: (ev: SearchBatchEvent) => void
  ): Promise<UnlistenFn> {
    return listen<SearchBatchEvent>("search-result-batch", (e) =>
      handler(e.payload)
    );
  },
  onDrivesChanged(handler: (drives: DriveInfo[]) => void): Promise<UnlistenFn> {
    return listen<DriveInfo[]>("drives-changed", (e) => handler(e.payload));
  },
};
