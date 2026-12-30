mod archive_ops;
mod clipboard_win32;
mod context_menu;
pub mod explore;
mod file_transfer;
mod folder_size;
pub mod folder_size_job;
mod fs_win32;
mod lru_cache;
mod models;
mod preview_ops;
mod search_ops;
mod shell_ops;
mod shell_overlays;
mod sta_host;
mod watcher;
pub mod watcher_life;
mod win32_util;
mod window_state;

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::file_transfer::TransferManager;
use crate::folder_size::FolderSizeManager;
use crate::models::{
    ClipboardFilesResult, ConflictItem, DirListingResult, DriveInfo, DropInspection,
    FilePreviewResult, ImageMetadataResult, OpResult, QuickAccessItem, ShellTypeInfo,
    SubfolderEntry, ZipEntryInfo,
};
use crate::search_ops::SearchManager;
use crate::shell_ops::{IconCache, ThumbnailCache};
use crate::shell_overlays::{ItemOverlayResult, ShellOverlayManager};
use crate::watcher::DirWatcherManager;
use crate::window_state::WindowStateManager;

pub struct AppState {
    pub folder_sizes: Arc<FolderSizeManager>,
    pub icons: Arc<IconCache>,
    pub thumbnails: Arc<ThumbnailCache>,
    pub overlays: Arc<ShellOverlayManager>,
    pub watcher: Arc<DirWatcherManager>,
    pub transfers: Arc<TransferManager>,
    pub searches: Arc<SearchManager>,
    pub window_state: Arc<WindowStateManager>,
    pub session_writes: tokio::sync::Mutex<()>,
}

/// Everything cached per path. Each file operation must drop both, or the UI keeps showing outdated
/// sizes or version-control overlays.
struct PathCaches {
    folder_sizes: Arc<FolderSizeManager>,
    overlays: Arc<ShellOverlayManager>,
}

impl PathCaches {
    fn invalidate(&self, paths: &[String]) {
        // An empty list would clear the caches entirely
        if !paths.is_empty() {
            self.folder_sizes.invalidate(paths);
            self.overlays.invalidate(paths);
        }
    }
}

impl AppState {
    fn path_caches(&self) -> PathCaches {
        PathCaches {
            folder_sizes: self.folder_sizes.clone(),
            overlays: self.overlays.clone(),
        }
    }
}

#[tauri::command]
fn get_system_theme() -> String {
    shell_ops::get_system_theme()
}

#[tauri::command]
async fn list_directory(path: String, show_hidden: bool) -> Result<DirListingResult, String> {
    tokio::task::spawn_blocking(move || {
        if let Some((zip_path, inner)) = archive_ops::parse_zip_virtual_path(&path) {
            archive_ops::list_zip_directory(&zip_path, &inner)
        } else {
            let listing = fs_win32::list_directory_fast(&path, show_hidden)?;
            shell_ops::allow_thumbnail_share(&listing.path);
            Ok(listing)
        }
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn list_subfolders(path: String, show_hidden: bool) -> Result<Vec<SubfolderEntry>, String> {
    tokio::task::spawn_blocking(move || {
        if let Some((zip_path, inner)) = archive_ops::parse_zip_virtual_path(&path) {
            archive_ops::list_zip_subfolders(&zip_path, &inner)
        } else {
            fs_win32::list_subfolders_fast(&path, show_hidden)
        }
    })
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
async fn get_large_path_icons(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    let icons = state.icons.clone();
    tokio::task::spawn_blocking(move || {
        let mut map = HashMap::new();
        for p in paths {
            if let Some(url) = icons.get_real_path_icon_large(&p) {
                map.insert(p, url);
            }
        }
        map
    })
    .await
    .map_err(|e| format!("Large path icon task error: {}", e))
}

#[tauri::command]
async fn get_thumbnails(
    state: State<'_, AppState>,
    items: Vec<(String, i64)>,
    size: u32,
) -> Result<HashMap<String, String>, String> {
    let thumbs = state.thumbnails.clone();
    tokio::task::spawn_blocking(move || {
        let mut map = HashMap::new();
        for (path, modified_ms) in items {
            if let Some(url) = thumbs.get_thumbnail(&path, modified_ms, size) {
                map.insert(path, url);
            }
        }
        map
    })
    .await
    .map_err(|e| format!("Thumbnail task error: {}", e))
}

#[tauri::command]
async fn get_item_overlays(
    state: State<'_, AppState>,
    paths: Vec<String>,
    large: bool,
    pane_id: Option<String>,
    generation: Option<u64>,
) -> Result<HashMap<String, ItemOverlayResult>, String> {
    state
        .overlays
        .get_overlays(pane_id.unwrap_or_default(), generation.unwrap_or(0), paths, large)
        .await
}

#[tauri::command]
fn cancel_overlays(state: State<'_, AppState>, pane_id: String, generation: u64) {
    state.overlays.bump_generation(&pane_id, generation);
}

#[tauri::command]
fn invalidate_overlays(state: State<'_, AppState>, paths: Vec<String>) {
    state.overlays.invalidate(&paths);
}

#[tauri::command]
async fn open_path(window: tauri::Window, path: String) -> Result<(), String> {
    let owner_hwnd_raw = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    tokio::task::spawn_blocking(move || shell_ops::open_path_with_hwnd(owner_hwnd_raw, &path))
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
async fn show_shell_context_menu(
    state: State<'_, AppState>,
    paths: Vec<String>,
    is_background: bool,
    extended: bool,
) -> Result<Option<String>, String> {
    let caches = state.path_caches();
    let inv_paths = paths.clone();

    let res = tokio::task::spawn_blocking(move || {
        sta_host::shell_ui().run(move || {
            context_menu::show_native_context_menu(paths, is_background, extended)
        })
    })
    .await
    .map_err(|e| format!("Task error: {}", e))???;

    if res.is_some() {
        caches.invalidate(&inv_paths);
    }
    Ok(res)
}

#[tauri::command]
async fn create_folder(
    state: State<'_, AppState>,
    parent: String,
    name: String,
) -> Result<OpResult, String> {
    let caches = state.path_caches();
    tokio::task::spawn_blocking(move || {
        let res = shell_ops::create_folder(&parent, &name);
        // Also after an error: part of the work may have been done
        caches.invalidate(&[parent]);
        res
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
    let caches = state.path_caches();
    tokio::task::spawn_blocking(move || {
        let res = shell_ops::create_file(&parent, &name);
        // Also after an error: part of the work may have been done
        caches.invalidate(&[parent]);
        res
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
    let caches = state.path_caches();
    tokio::task::spawn_blocking(move || {
        let res = shell_ops::rename_item(&path, &new_name);
        // Also after an error: part of the work may have been done
        caches.invalidate(&[path]);
        res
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
    let caches = state.path_caches();
    tokio::task::spawn_blocking(move || {
        let inv = paths.clone();
        let res = shell_ops::delete_items(paths, permanent);
        // Also after an error: part of the work may have been done
        caches.invalidate(&inv);
        res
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
    let caches = state.path_caches();
    tokio::task::spawn_blocking(move || {
        let mut inv = sources.clone();
        inv.push(dest_dir.clone());
        let res = shell_ops::copy_or_move_items(sources, &dest_dir, is_move);
        // Also after an error: part of the work may have been done
        caches.invalidate(&inv);
        res
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn check_transfer_conflicts(
    sources: Vec<String>,
    dest_dir: String,
) -> Result<Vec<ConflictItem>, String> {
    tokio::task::spawn_blocking(move || file_transfer::check_transfer_conflicts(&sources, &dest_dir))
        .await
        .map_err(|e| format!("Task error: {}", e))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn start_file_transfer(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
    sources: Vec<String>,
    dest_dir: String,
    is_move: bool,
    conflict_policy: String,
    item_policies: Option<HashMap<String, String>>,
) -> Result<OpResult, String> {
    let caches = state.path_caches();
    let transfers = state.transfers.clone();
    tokio::task::spawn_blocking(move || {
        let mut inv = sources.clone();
        inv.push(dest_dir.clone());
        let res = file_transfer::run_file_transfer(
            &app,
            &transfers,
            &job_id,
            sources,
            &dest_dir,
            is_move,
            &conflict_policy,
            item_policies,
        );
        // Also after an error: part of the work may have been done
        caches.invalidate(&inv);
        res
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
fn cancel_file_transfer(state: State<'_, AppState>, job_id: String) {
    state.transfers.cancel(&job_id);
}

#[tauri::command]
fn pause_file_transfer(state: State<'_, AppState>, job_id: String) {
    state.transfers.pause(&job_id);
}

#[tauri::command]
fn resume_file_transfer(state: State<'_, AppState>, job_id: String) {
    state.transfers.resume(&job_id);
}

#[tauri::command]
async fn move_exact_pairs(
    state: State<'_, AppState>,
    pairs: Vec<(String, String)>,
) -> Result<OpResult, String> {
    let caches = state.path_caches();
    tokio::task::spawn_blocking(move || {
        let mut inv = Vec::new();
        for (a, b) in &pairs {
            inv.push(a.clone());
            inv.push(b.clone());
        }
        let res = shell_ops::move_exact_pairs(pairs);
        // Also after an error: part of the work may have been done
        caches.invalidate(&inv);
        res
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn restore_from_trash(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<OpResult, String> {
    let caches = state.path_caches();
    tokio::task::spawn_blocking(move || {
        let inv = paths.clone();
        let res = shell_ops::restore_from_trash(paths);
        // Also after an error: part of the work may have been done
        caches.invalidate(&inv);
        res
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn set_clipboard_files(paths: Vec<String>, is_cut: bool) -> Result<(), String> {
    tokio::task::spawn_blocking(move || clipboard_win32::set_clipboard_files(&paths, is_cut))
        .await
        .map_err(|e| format!("Clipboard task error: {}", e))?
}

#[tauri::command]
async fn get_clipboard_files() -> Result<Option<ClipboardFilesResult>, String> {
    tokio::task::spawn_blocking(clipboard_win32::get_clipboard_files)
        .await
        .map_err(|e| format!("Clipboard task error: {}", e))?
}

#[tauri::command]
async fn clear_clipboard_if_cut() -> Result<(), String> {
    tokio::task::spawn_blocking(clipboard_win32::clear_clipboard_if_cut)
        .await
        .map_err(|e| format!("Clipboard task error: {}", e))?
}

#[tauri::command]
async fn inspect_drop(paths: Vec<String>) -> Result<DropInspection, String> {
    // Before anything slow: the user lets go of the keys right after the mouse button
    let (ctrl, shift) = clipboard_win32::drag_modifiers();
    tokio::task::spawn_blocking(move || DropInspection {
        ctrl,
        shift,
        dirs: paths
            .into_iter()
            .filter(|p| win32_util::to_win32_extended_path_buf(p.as_ref()).is_dir())
            .collect(),
    })
    .await
    .map_err(|e| format!("Task error: {}", e))
}

#[tauri::command]
async fn start_native_drag(window: tauri::Window, paths: Vec<String>) -> Result<String, String> {
    let owner_hwnd_raw = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let res = clipboard_win32::start_native_file_drag(owner_hwnd_raw, paths);
            let _ = tx.send(res);
        })
        .map_err(|e| format!("メインスレッド実行エラー: {}", e))?;
    rx.await
        .map_err(|_| "ドラッグ応答待機エラー".to_string())?
}

#[tauri::command]
async fn list_zip_entries(zip_path: String) -> Result<Vec<ZipEntryInfo>, String> {
    tokio::task::spawn_blocking(move || archive_ops::list_zip_entries(&zip_path))
        .await
        .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn extract_zip(
    state: State<'_, AppState>,
    zip_path: String,
    dest_dir: String,
    into_new_folder: bool,
) -> Result<OpResult, String> {
    let caches = state.path_caches();
    tokio::task::spawn_blocking(move || {
        let res = archive_ops::extract_zip(&zip_path, &dest_dir, into_new_folder);
        // Also after an error: part of the work may have been done
        caches.invalidate(&[dest_dir]);
        res
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn extract_zip_items_to_dir(
    state: State<'_, AppState>,
    virtual_paths: Vec<String>,
    dest_dir: String,
    unique_if_exists: Option<bool>,
) -> Result<OpResult, String> {
    let caches = state.path_caches();
    tokio::task::spawn_blocking(move || {
        let res = archive_ops::extract_zip_items_to_dir(
            virtual_paths,
            &dest_dir,
            unique_if_exists.unwrap_or(true),
        );
        // Also after an error: part of the work may have been done
        caches.invalidate(&[dest_dir]);
        res
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn extract_zip_items_to_temp(virtual_paths: Vec<String>) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || archive_ops::extract_zip_items_to_temp(virtual_paths))
        .await
        .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn read_file_preview(path: String, max_bytes: Option<usize>) -> Result<FilePreviewResult, String> {
    tokio::task::spawn_blocking(move || {
        preview_ops::read_file_preview(&path, max_bytes.unwrap_or(96 * 1024))
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn read_image_metadata(path: String) -> Result<Option<ImageMetadataResult>, String> {
    tokio::task::spawn_blocking(move || preview_ops::read_image_metadata(&path))
        .await
        .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
fn start_recursive_search(
    app: AppHandle,
    state: State<'_, AppState>,
    pane_id: String,
    search_id: u64,
    root_dir: String,
    query: String,
    show_hidden: bool,
) {
    state
        .searches
        .start_search(app, pane_id, search_id, root_dir, query, show_hidden);
}

#[tauri::command]
fn cancel_recursive_search(state: State<'_, AppState>, pane_id: String) {
    state.searches.cancel_pane(&pane_id);
}

fn session_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Config dir error: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Config dir create error: {}", e))?;
    Ok(dir.join("session.json"))
}

/// `Ok(None)` strictly means "there is no saved session yet". Any other problem is an error, so the
/// frontend never mistakes an unreadable session for a fresh start and overwrites it.
#[tauri::command]
async fn load_session(app: AppHandle) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        let path = session_file_path(&app)?;
        match fs::read_to_string(&path) {
            Ok(content) => {
                // The frontend starts over from defaults and saves those: keep what was there
                if serde_json::from_str::<serde::de::IgnoredAny>(&content).is_err() {
                    let _ = fs::copy(&path, path.with_file_name("session.corrupt.json"));
                }
                Ok(Some(content))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Read session error: {}", e)),
        }
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

#[tauri::command]
async fn save_session(
    app: AppHandle,
    state: State<'_, AppState>,
    json: String,
) -> Result<(), String> {
    // Writes go to disk one after the other, in the order they arrived
    let _order = state.session_writes.lock().await;
    tokio::task::spawn_blocking(move || {
        let path = session_file_path(&app)?;
        win32_util::atomic_write_file(&path, json.as_bytes())
            .map_err(|e| format!("Write session error: {}", e))
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_thumb_query(query: &str) -> (String, i64, u32) {
    let mut path = String::new();
    let mut mtime: i64 = 0;
    let mut size: u32 = 96;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            match k {
                "path" => path = percent_decode_utf8(v),
                "mtime" => mtime = v.parse::<i64>().unwrap_or(0),
                "size" => size = v.parse::<u32>().unwrap_or(96),
                _ => {}
            }
        }
    }
    (path, mtime, size)
}

fn thumbnail_response(
    thumbs: &ThumbnailCache,
    query: &str,
) -> Result<tauri::http::Response<Vec<u8>>, tauri::http::Error> {
    let (path, mtime, size) = parse_thumb_query(query);
    if !shell_ops::is_thumbnail_allowed(&path) {
        return tauri::http::Response::builder().status(400).body(Vec::new());
    }
    match thumbs.get_thumbnail_png(&path, mtime, size) {
        Some(png_bytes) => tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", "image/png")
            .header("Cache-Control", "public, max-age=3600")
            .body((*png_bytes).clone()),
        None => tauri::http::Response::builder().status(404).body(Vec::new()),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let thumbs_for_protocol = Arc::new(ThumbnailCache::new());
    let thumbs_state = thumbs_for_protocol.clone();
    // Thumbnail extraction decodes whole images: without a cap, scrolling through a photo folder
    // would occupy every blocking thread and stall all file operations
    let thumb_slots = Arc::new(tokio::sync::Semaphore::new(6));

    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("swiftexplorer-thumb", move |_ctx, req, responder| {
            let query = req.uri().query().unwrap_or("").to_string();
            let thumbs = thumbs_for_protocol.clone();
            let slots = thumb_slots.clone();
            tauri::async_runtime::spawn(async move {
                let _slot = slots.acquire_owned().await;
                let _ = tokio::task::spawn_blocking(move || {
                    if let Ok(resp) = thumbnail_response(&thumbs, &query) {
                        responder.respond(resp);
                    }
                })
                .await;
            });
        })
        .manage(AppState {
            folder_sizes: Arc::new(FolderSizeManager::new()),
            icons: Arc::new(IconCache::new()),
            thumbnails: thumbs_state,
            overlays: Arc::new(ShellOverlayManager::new()),
            watcher: Arc::new(DirWatcherManager::new()),
            transfers: Arc::new(TransferManager::new()),
            searches: Arc::new(SearchManager::new()),
            window_state: Arc::new(WindowStateManager::new()),
            session_writes: tokio::sync::Mutex::new(()),
        })
        .on_window_event(|window, event| {
            let state = window.state::<AppState>();
            state.window_state.handle_window_event(window, event);
        })
        .setup(|app| {
            // Restore saved window position, size, and maximized state before showing
            if let Some(main_window) = app.get_webview_window("main") {
                let state = app.state::<AppState>();
                state
                    .window_state
                    .restore_main_window(app.handle(), &main_window.as_ref().window());
            }

            // Clean up any stale temporary ZIP staging folders from prior sessions
            tauri::async_runtime::spawn_blocking(archive_ops::cleanup_zip_stage);

            // Lightweight drive mask watcher (detects USB / external drive hot-plug)
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut last_mask = fs_win32::get_logical_drives_mask();
                loop {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    let cur = fs_win32::get_logical_drives_mask();
                    if cur != last_mask {
                        last_mask = cur;
                        let drives = tokio::task::spawn_blocking(fs_win32::get_drives)
                            .await
                            .unwrap_or_default();
                        let _ = handle.emit("drives-changed", drives);
                    }
                }
            });
            Ok(())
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
            get_large_path_icons,
            get_thumbnails,
            get_item_overlays,
            cancel_overlays,
            invalidate_overlays,
            open_path,
            open_in_windows_explorer,
            open_terminal,
            show_properties,
            show_shell_context_menu,
            create_folder,
            create_file,
            rename_item,
            delete_items,
            copy_or_move_items,
            check_transfer_conflicts,
            start_file_transfer,
            cancel_file_transfer,
            pause_file_transfer,
            resume_file_transfer,
            move_exact_pairs,
            restore_from_trash,
            set_clipboard_files,
            get_clipboard_files,
            clear_clipboard_if_cut,
            inspect_drop,
            start_native_drag,
            list_zip_entries,
            extract_zip,
            extract_zip_items_to_dir,
            extract_zip_items_to_temp,
            read_file_preview,
            read_image_metadata,
            start_recursive_search,
            cancel_recursive_search,
            load_session,
            save_session,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SwiftExplorer");
}
