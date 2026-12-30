import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  DirListingResult,
  DriveInfo,
  FolderSizeEvent,
  OpResult,
  QuickAccessItem,
  ShellTypeInfo,
  SubfolderEntry,
} from "./types";

export const api = {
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
};
