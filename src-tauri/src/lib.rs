mod folder_size;
mod fs_win32;
mod models;
mod shell_ops;
mod watcher;

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::folder_size::FolderSizeManager;
use crate::models::{
    DirListingResult, DriveInfo, OpResult, QuickAccessItem, ShellTypeInfo, SubfolderEntry,
};
use crate::shell_ops::IconCache;
use crate::watcher::DirWatcherManager;

pub struct AppState {
    pub folder_sizes: Arc<FolderSizeManager>,
    pub icons: Arc<IconCache>,
    pub watcher: Arc<DirWatcherManager>,
}

#[tauri::command]
fn get_system_theme() -> String {
    shell_ops::get_system_theme()
}

#[tauri::command]
async fn list_directory(path: String, show_hidden: bool) -> Result<DirListingResult, String> {
    tokio::task::spawn_blocking(move || fs_win32::list_directory_fast(&path, show_hidden))
        .await
        .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn list_subfolders(path: String, show_hidden: bool) -> Result<Vec<SubfolderEntry>, String> {
    tokio::task::spawn_blocking(move || fs_win32::list_subfolders_fast(&path, show_hidden))
        .await
        .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn get_drives() -> Result<Vec<DriveInfo>, String> {
    tokio::task::spawn_blocking(fs_win32::get_drives)
        .await
        .map_err(|e| format!("Task error: {}", e))
}

#[tauri::command]
async fn get_quick_access() -> Result<Vec<QuickAccessItem>, String> {
    tokio::task::spawn_blocking(fs_win32::get_quick_access)
        .await
        .map_err(|e| format!("Task error: {}", e))
}

#[tauri::command]
fn request_folder_sizes(
    app: AppHandle,
    state: State<'_, AppState>,
    pane_id: String,
    request_id: u64,
    folder_paths: Vec<String>,
    force_recalc: bool,
) {
    state
        .folder_sizes
        .request_sizes(app, pane_id, request_id, folder_paths, force_recalc);
}

#[tauri::command]
fn cancel_folder_sizes(state: State<'_, AppState>, pane_id: String) {
    state.folder_sizes.cancel_pane(&pane_id);
}

#[tauri::command]
fn invalidate_folder_sizes(state: State<'_, AppState>, paths: Vec<String>) {
    state.folder_sizes.invalidate(&paths);
}

#[tauri::command]
fn set_watched_dirs(app: AppHandle, state: State<'_, AppState>, paths: Vec<String>) {
    state.watcher.set_watched_dirs(app, paths);
}

#[tauri::command]
async fn get_shell_types(
    state: State<'_, AppState>,
    extensions: Vec<String>,
) -> Result<HashMap<String, ShellTypeInfo>, String> {
    let icons = state.icons.clone();
    tokio::task::spawn_blocking(move || {
        let mut map = HashMap::new();
        map.insert("__dir__".to_string(), icons.get_type_info("", true));
        map.insert("__file__".to_string(), icons.get_type_info("", false));
        for ext in extensions {
            let lower = ext.to_ascii_lowercase();
            if lower.is_empty() || map.contains_key(&lower) {
                continue;
            }
            map.insert(lower.clone(), icons.get_type_info(&lower, false));
        }
        map
    })
    .await
    .map_err(|e| format!("Icon task error: {}", e))
}

#[tauri::command]
async fn get_path_icons(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    let icons = state.icons.clone();
    tokio::task::spawn_blocking(move || {
        let mut map = HashMap::new();
        for p in paths {
            if let Some(url) = icons.get_real_path_icon(&p) {
                map.insert(p, url);
            }
        }
        map
    })
    .await
    .map_err(|e| format!("Path icon task error: {}", e))
}

#[tauri::command]
async fn open_path(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || shell_ops::open_path(&path))
        .await
        .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn open_in_windows_explorer(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || shell_ops::open_in_windows_explorer(&path))
        .await
        .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn open_terminal(dir_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || shell_ops::open_terminal(&dir_path))
        .await
        .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn show_properties(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || shell_ops::show_properties(&path))
        .await
        .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn create_folder(
    state: State<'_, AppState>,
    parent: String,
    name: String,
) -> Result<OpResult, String> {
    let fsize = state.folder_sizes.clone();
    tokio::task::spawn_blocking(move || {
        let res = shell_ops::create_folder(&parent, &name)?;
        fsize.invalidate(&[parent]);
        Ok(res)
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn create_file(
    state: State<'_, AppState>,
    parent: String,
    name: String,
) -> Result<OpResult, String> {
    let fsize = state.folder_sizes.clone();
    tokio::task::spawn_blocking(move || {
        let res = shell_ops::create_file(&parent, &name)?;
        fsize.invalidate(&[parent]);
        Ok(res)
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn rename_item(
    state: State<'_, AppState>,
    path: String,
    new_name: String,
) -> Result<OpResult, String> {
    let fsize = state.folder_sizes.clone();
    tokio::task::spawn_blocking(move || {
        let res = shell_ops::rename_item(&path, &new_name)?;
        fsize.invalidate(&[path]);
        Ok(res)
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn delete_items(
    state: State<'_, AppState>,
    paths: Vec<String>,
    permanent: bool,
) -> Result<OpResult, String> {
    let fsize = state.folder_sizes.clone();
    tokio::task::spawn_blocking(move || {
        let inv = paths.clone();
        let res = shell_ops::delete_items(paths, permanent)?;
        fsize.invalidate(&inv);
        Ok(res)
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn copy_or_move_items(
    state: State<'_, AppState>,
    sources: Vec<String>,
    dest_dir: String,
    is_move: bool,
) -> Result<OpResult, String> {
    let fsize = state.folder_sizes.clone();
    tokio::task::spawn_blocking(move || {
        let mut inv = sources.clone();
        inv.push(dest_dir.clone());
        let res = shell_ops::copy_or_move_items(sources, &dest_dir, is_move)?;
        fsize.invalidate(&inv);
        Ok(res)
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

fn session_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Config dir error: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Config dir create error: {}", e))?;
    Ok(dir.join("session.json"))
}

#[tauri::command]
fn load_session(app: AppHandle) -> Result<Option<String>, String> {
    let path = session_file_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(&path).map_err(|e| format!("Read session error: {}", e))?;
    Ok(Some(content))
}

#[tauri::command]
fn save_session(app: AppHandle, json: String) -> Result<(), String> {
    let path = session_file_path(&app)?;
    fs::write(&path, json).map_err(|e| format!("Write session error: {}", e))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState {
            folder_sizes: Arc::new(FolderSizeManager::new()),
            icons: Arc::new(IconCache::new()),
            watcher: Arc::new(DirWatcherManager::new()),
        })
        .invoke_handler(tauri::generate_handler![
            get_system_theme,
            list_directory,
            list_subfolders,
            get_drives,
            get_quick_access,
            request_folder_sizes,
            cancel_folder_sizes,
            invalidate_folder_sizes,
            set_watched_dirs,
            get_shell_types,
            get_path_icons,
            open_path,
            open_in_windows_explorer,
            open_terminal,
            show_properties,
            create_folder,
            create_file,
            rename_item,
            delete_items,
            copy_or_move_items,
            load_session,
            save_session,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SwiftExplorer");
}
