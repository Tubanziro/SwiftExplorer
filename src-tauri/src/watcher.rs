use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use dashmap::DashMap;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

pub struct DirWatcherManager {
    watcher: Mutex<Option<RecommendedWatcher>>,
    watched_paths: Mutex<HashSet<PathBuf>>,
    last_emit: Arc<DashMap<String, Instant>>,
}

impl DirWatcherManager {
    pub fn new() -> Self {
        Self {
            watcher: Mutex::new(None),
            watched_paths: Mutex::new(HashSet::new()),
            last_emit: Arc::new(DashMap::new()),
        }
    }

    pub fn ensure_initialized(&self, app: AppHandle) {
        let mut guard = self.watcher.lock().unwrap();
        if guard.is_some() {
            return;
        }
        let last_emit = self.last_emit.clone();
        let watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            if let Ok(event) = res {
                let mut dirs_to_notify = HashSet::new();
                for p in &event.paths {
                    if let Some(parent) = p.parent() {
                        dirs_to_notify.insert(parent.to_string_lossy().to_string());
                    }
                }
                let now = Instant::now();
                for dir in dirs_to_notify {
                    let key = dir.to_ascii_lowercase();
                    let should_emit = match last_emit.get(&key) {
                        Some(prev) => now.duration_since(*prev) >= Duration::from_millis(180),
                        None => true,
                    };
                    if should_emit {
                        last_emit.insert(key, now);
                        let _ = app.emit("dir-changed", dir);
                    }
                }
            }
        });
        if let Ok(w) = watcher {
            *guard = Some(w);
        }
    }

    pub fn set_watched_dirs(&self, app: AppHandle, paths: Vec<String>) {
        self.ensure_initialized(app);

        let desired: HashSet<PathBuf> = paths
            .into_iter()
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .collect();

        let mut watcher_guard = self.watcher.lock().unwrap();
        let Some(watcher) = watcher_guard.as_mut() else {
            return;
        };
        let mut watched = self.watched_paths.lock().unwrap();

        let to_remove: Vec<PathBuf> = watched.difference(&desired).cloned().collect();
        for p in to_remove {
            let _ = watcher.unwatch(&p);
            watched.remove(&p);
        }

        let to_add: Vec<PathBuf> = desired.difference(&watched).cloned().collect();
        for p in to_add {
            if watcher.watch(&p, RecursiveMode::NonRecursive).is_ok() {
                watched.insert(p);
            }
        }
    }
}
