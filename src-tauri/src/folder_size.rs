use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use dashmap::DashMap;
use tauri::{AppHandle, Emitter};

use crate::fs_win32::calculate_folder_size_fast;
use crate::models::FolderSizeEvent;

#[derive(Clone)]
pub struct CachedFolderSize {
    pub size: u64,
    pub file_count: u64,
    pub dir_count: u64,
    pub computed_at: Instant,
}

pub struct FolderSizeManager {
    cache: Arc<DashMap<String, CachedFolderSize>>,
    pane_cancels: Arc<DashMap<String, Arc<AtomicBool>>>,
}

impl FolderSizeManager {
    pub fn new() -> Self {
        Self {
            cache: Arc::new(DashMap::new()),
            pane_cancels: Arc::new(DashMap::new()),
        }
    }

    pub fn invalidate(&self, paths: &[String]) {
        if paths.is_empty() {
            self.cache.clear();
            return;
        }
        for p in paths {
            let key = p.to_ascii_lowercase();
            self.cache.remove(&key);
            // Also invalidate ancestor folders whose total size may have changed
            let mut cur = std::path::Path::new(p).parent();
            while let Some(parent) = cur {
                self.cache
                    .remove(&parent.to_string_lossy().to_ascii_lowercase());
                cur = parent.parent();
            }
        }
    }

    pub fn cancel_pane(&self, pane_id: &str) {
        if let Some(flag) = self.pane_cancels.get(pane_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    /// Starts async background calculation for a list of folders in a pane.
    /// Cached values (under 120s) are emitted immediately; others stream in as they finish.
    pub fn request_sizes(
        &self,
        app: AppHandle,
        pane_id: String,
        request_id: u64,
        folder_paths: Vec<String>,
        force_recalc: bool,
    ) {
        // Cancel any previous calculation for this pane
        let cancel_flag = Arc::new(AtomicBool::new(false));
        if let Some(prev) = self.pane_cancels.insert(pane_id.clone(), cancel_flag.clone()) {
            prev.store(true, Ordering::Relaxed);
        }

        let cache = self.cache.clone();
        let ttl = Duration::from_secs(120);

        tauri::async_runtime::spawn_blocking(move || {
            let mut to_compute = Vec::new();

            // First emit cached results instantaneously
            for path in folder_paths {
                if cancel_flag.load(Ordering::Relaxed) {
                    return;
                }
                let key = path.to_ascii_lowercase();
                if !force_recalc {
                    if let Some(entry) = cache.get(&key) {
                        if entry.computed_at.elapsed() < ttl {
                            let _ = app.emit(
                                "folder-size-update",
                                FolderSizeEvent {
                                    pane_id: pane_id.clone(),
                                    request_id,
                                    path: path.clone(),
                                    size: entry.size,
                                    file_count: entry.file_count,
                                    dir_count: entry.dir_count,
                                    cached: true,
                                },
                            );
                            continue;
                        }
                    }
                }
                to_compute.push(path);
            }

            // Compute remaining folders one by one (each internally parallelized with rayon)
            // so visible folders populate progressively instead of waiting for the largest folder.
            for path in to_compute {
                if cancel_flag.load(Ordering::Relaxed) {
                    return;
                }
                let (size, file_count, dir_count) = calculate_folder_size_fast(&path, &cancel_flag);
                if cancel_flag.load(Ordering::Relaxed) {
                    return;
                }
                cache.insert(
                    path.to_ascii_lowercase(),
                    CachedFolderSize {
                        size,
                        file_count,
                        dir_count,
                        computed_at: Instant::now(),
                    },
                );
                let _ = app.emit(
                    "folder-size-update",
                    FolderSizeEvent {
                        pane_id: pane_id.clone(),
                        request_id,
                        path,
                        size,
                        file_count,
                        dir_count,
                        cached: false,
                    },
                );
            }
        });
    }
}
