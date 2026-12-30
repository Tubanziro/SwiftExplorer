use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use dashmap::mapref::entry::Entry;
use dashmap::DashMap;
use rayon::prelude::*;
use tauri::{AppHandle, Emitter};

use crate::folder_size_job::{FolderSizeHub, FolderSizeOutlet, JobEffect, JobEvent};
use crate::fs_win32::calculate_folder_size_with_callback;
use crate::lru_cache::BoundedLru;
use crate::models::FolderSizeEvent;
use crate::win32_util::normalize_win_path_key;

#[derive(Clone)]
pub struct CachedFolderSize {
    pub size: u64,
    pub file_count: u64,
    pub dir_count: u64,
    pub computed_at: Instant,
}

fn as_prefix(key: &str) -> String {
    if key.ends_with('\\') {
        key.to_string()
    } else {
        format!("{}\\", key)
    }
}

/// Remembers recent invalidations so a scan that started before one of them cannot put its stale
/// result back into the cache.
#[derive(Default)]
struct InvalidationLog {
    epoch: u64,
    /// (epoch, normalized key); `None` = everything was invalidated
    recent: VecDeque<(u64, Option<String>)>,
}

impl InvalidationLog {
    const CAPACITY: usize = 512;

    fn record(&mut self, key: Option<String>) {
        self.epoch += 1;
        if self.recent.len() >= Self::CAPACITY {
            self.recent.pop_front();
        }
        self.recent.push_back((self.epoch, key));
    }

    /// Was `key`, an ancestor or a descendant of it invalidated after `since`?
    fn touched_since(&self, key: &str, since: u64) -> bool {
        if self.epoch == since {
            return false;
        }
        if self.recent.front().is_some_and(|(e, _)| *e > since + 1) {
            return true; // log overflowed: assume the worst
        }
        self.recent
            .iter()
            .filter(|(e, _)| *e > since)
            .any(|(_, k)| match k {
                None => true,
                Some(k) => {
                    k == key || key.starts_with(&as_prefix(k)) || k.starts_with(&as_prefix(key))
                }
            })
    }
}

struct NoopOutlet;
impl FolderSizeOutlet for NoopOutlet {
    fn apply(&self, _effect: JobEffect) {}
}

struct CancelOutlet<'a> {
    pane_id: &'a str,
    pane_cancels: &'a DashMap<(String, u64), Arc<AtomicBool>>,
    started: std::cell::Cell<Option<u64>>,
}

impl FolderSizeOutlet for CancelOutlet<'_> {
    fn apply(&self, effect: JobEffect) {
        match effect {
            JobEffect::StartWorker {
                req_id,
                cancel_prev,
            } => {
                if let Some(old) = cancel_prev {
                    if let Some((_, flag)) = self.pane_cancels.remove(&(self.pane_id.to_string(), old)) {
                        flag.store(true, Ordering::Relaxed);
                    }
                }
                self.started.set(Some(req_id));
            }
            JobEffect::CancelWorker(old) => {
                if let Some((_, flag)) = self.pane_cancels.remove(&(self.pane_id.to_string(), old)) {
                    flag.store(true, Ordering::Relaxed);
                }
            }
            JobEffect::EmitResult(_) => {}
        }
    }
}

struct EmitOutlet<'a> {
    app: &'a AppHandle,
    event: FolderSizeEvent,
}

impl FolderSizeOutlet for EmitOutlet<'_> {
    fn apply(&self, effect: JobEffect) {
        if let JobEffect::EmitResult(_) = effect {
            let _ = self.app.emit("folder-size-update", self.event.clone());
        }
    }
}

fn build_dedicated_pool() -> Option<Arc<rayon::ThreadPool>> {
    let threads = std::thread::available_parallelism()
        .map(|n| (n.get() / 2).clamp(2, 4))
        .unwrap_or(2);
    rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .thread_name(|idx| format!("swift-fsize-{}", idx))
        .build()
        .ok()
        .map(Arc::new)
}

pub struct FolderSizeManager {
    cache: Arc<BoundedLru<String, CachedFolderSize>>,
    invalidations: Arc<Mutex<InvalidationLog>>,
    pane_hubs: Arc<DashMap<String, Arc<FolderSizeHub>>>,
    pane_cancels: Arc<DashMap<(String, u64), Arc<AtomicBool>>>,
    pool: Option<Arc<rayon::ThreadPool>>,
}

impl FolderSizeManager {
    pub fn new() -> Self {
        Self {
            cache: Arc::new(BoundedLru::new(8000)),
            invalidations: Arc::new(Mutex::new(InvalidationLog::default())),
            pane_hubs: Arc::new(DashMap::new()),
            pane_cancels: Arc::new(DashMap::new()),
            pool: build_dedicated_pool(),
        }
    }

    fn hub_for(&self, pane_id: &str) -> Arc<FolderSizeHub> {
        self.pane_hubs
            .entry(pane_id.to_string())
            .or_insert_with(|| Arc::new(FolderSizeHub::default()))
            .clone()
    }

    pub fn invalidate(&self, paths: &[String]) {
        // Held until the cache is cleaned: inserts check the log under the same lock
        let mut log = self.invalidations.lock().unwrap_or_else(|p| p.into_inner());
        if paths.is_empty() {
            log.record(None);
            self.cache.clear();
            return;
        }
        let mut target_prefixes: Vec<String> = Vec::with_capacity(paths.len());
        for p in paths {
            let key = normalize_win_path_key(Path::new(p));
            self.cache.remove(&key);
            target_prefixes.push(as_prefix(&key));
            log.record(Some(key));

            let mut cur = Path::new(p).parent();
            while let Some(parent) = cur {
                self.cache.remove(&normalize_win_path_key(parent));
                cur = parent.parent();
            }
        }
        // Also remove cached descendants so deleted/moved subtrees do not leave stale sizes
        self.cache.retain(|k, _| {
            !target_prefixes.iter().any(|pref| k.starts_with(pref))
        });
    }

    pub fn cancel_pane(&self, pane_id: &str) {
        if let Some(hub) = self.pane_hubs.get(pane_id) {
            let outlet = CancelOutlet {
                pane_id,
                pane_cancels: &self.pane_cancels,
                started: std::cell::Cell::new(None),
            };
            hub.update(&outlet, JobEvent::Cancel);
        }
    }

    pub fn request_sizes(
        &self,
        app: AppHandle,
        pane_id: String,
        request_id: u64,
        folder_paths: Vec<String>,
        force_recalc: bool,
    ) {
        // Pre-register the cancel flag BEFORE hub.update so a concurrent superseding request
        // always finds and signals our cancel flag without racing.
        let cancel_flag = Arc::new(AtomicBool::new(false));
        match self.pane_cancels.entry((pane_id.clone(), request_id)) {
            // Same request sent twice: keep the flag of the worker that is already running
            Entry::Occupied(_) => return,
            Entry::Vacant(slot) => {
                slot.insert(cancel_flag.clone());
            }
        }

        let hub = self.hub_for(&pane_id);
        let outlet = CancelOutlet {
            pane_id: &pane_id,
            pane_cancels: &self.pane_cancels,
            started: std::cell::Cell::new(None),
        };
        hub.update(&outlet, JobEvent::Request(request_id));
        let Some(accepted_id) = outlet.started.get() else {
            self.pane_cancels.remove(&(pane_id, request_id));
            return;
        };
        if accepted_id != request_id {
            self.pane_cancels.remove(&(pane_id.clone(), request_id));
            self.pane_cancels
                .insert((pane_id.clone(), accepted_id), cancel_flag.clone());
        }

        let cache = self.cache.clone();
        let invalidations = self.invalidations.clone();
        let pane_cancels = self.pane_cancels.clone();
        let pool = self.pool.clone();
        let ttl = Duration::from_secs(120);

        tauri::async_runtime::spawn_blocking(move || {
            let mut to_compute = Vec::new();

            for path in folder_paths {
                if cancel_flag.load(Ordering::Relaxed) {
                    pane_cancels.remove(&(pane_id, accepted_id));
                    return;
                }
                let key = normalize_win_path_key(Path::new(&path));
                if !force_recalc {
                    if let Some(entry) = cache.get(&key) {
                        if entry.computed_at.elapsed() < ttl {
                            let emit = EmitOutlet {
                                app: &app,
                                event: FolderSizeEvent {
                                    pane_id: pane_id.clone(),
                                    request_id: accepted_id,
                                    path: path.clone(),
                                    size: entry.size,
                                    file_count: entry.file_count,
                                    dir_count: entry.dir_count,
                                    cached: true,
                                },
                            };
                            hub.update(&emit, JobEvent::EmitProgress(accepted_id));
                            continue;
                        }
                    }
                }
                to_compute.push(path);
            }

            let started_epoch = invalidations
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .epoch;
            let store = |path: &str, size: u64, file_count: u64, dir_count: u64| {
                let key = normalize_win_path_key(Path::new(path));
                let log = invalidations.lock().unwrap_or_else(|p| p.into_inner());
                if log.touched_since(&key, started_epoch) {
                    return;
                }
                cache.insert(
                    key,
                    CachedFolderSize {
                        size,
                        file_count,
                        dir_count,
                        computed_at: Instant::now(),
                    },
                );
            };

            // Compute uncached folders concurrently on our dedicated Rayon pool so a single huge
            // folder never blocks small sibling folders, and populate bottom-up subdir cache!
            let compute_all = || {
                to_compute.par_iter().for_each(|path| {
                    if cancel_flag.load(Ordering::Relaxed) {
                        return;
                    }
                    let (size, file_count, dir_count) =
                        calculate_folder_size_with_callback(path, &cancel_flag, &store);
                    if cancel_flag.load(Ordering::Relaxed) {
                        return;
                    }
                    store(path, size, file_count, dir_count);
                    let emit = EmitOutlet {
                        app: &app,
                        event: FolderSizeEvent {
                            pane_id: pane_id.clone(),
                            request_id: accepted_id,
                            path: path.clone(),
                            size,
                            file_count,
                            dir_count,
                            cached: false,
                        },
                    };
                    hub.update(&emit, JobEvent::EmitProgress(accepted_id));
                });
            };

            if let Some(ref p) = pool {
                p.install(compute_all);
            } else {
                compute_all();
            }

            if !cancel_flag.load(Ordering::Relaxed) {
                hub.update(&NoopOutlet, JobEvent::Complete(accepted_id));
            }
            pane_cancels.remove(&(pane_id, accepted_id));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn insert_cached(mgr: &FolderSizeManager, path: &str, size: u64) {
        mgr.cache.insert(
            path.to_ascii_lowercase(),
            CachedFolderSize {
                size,
                file_count: 1,
                dir_count: 0,
                computed_at: Instant::now(),
            },
        );
    }

    #[test]
    fn invalidate_removes_target_and_ancestors_only() {
        let mgr = FolderSizeManager::new();
        insert_cached(&mgr, "D:\\Work\\Project\\Sub", 10);
        insert_cached(&mgr, "D:\\Work\\Project", 20);
        insert_cached(&mgr, "D:\\Work", 30);
        insert_cached(&mgr, "D:\\Other", 40);

        mgr.invalidate(&["D:\\Work\\Project\\Sub".to_string()]);

        assert!(!mgr.cache.contains_key(&"d:\\work\\project\\sub".to_string()));
        assert!(!mgr.cache.contains_key(&"d:\\work\\project".to_string()));
        assert!(!mgr.cache.contains_key(&"d:\\work".to_string()));
        assert!(mgr.cache.contains_key(&"d:\\other".to_string()));
    }

    #[test]
    fn invalidate_with_empty_slice_clears_entire_cache() {
        let mgr = FolderSizeManager::new();
        insert_cached(&mgr, "C:\\Alpha", 1);
        insert_cached(&mgr, "D:\\Beta", 2);
        mgr.invalidate(&[]);
        assert!(mgr.cache.is_empty());
    }

    #[test]
    fn cancel_pane_sets_cancel_flag_via_hub() {
        let mgr = FolderSizeManager::new();
        let hub = mgr.hub_for("pane-1");
        let outlet = CancelOutlet {
            pane_id: "pane-1",
            pane_cancels: &mgr.pane_cancels,
            started: std::cell::Cell::new(None),
        };
        hub.update(&outlet, JobEvent::Request(1));
        let flag = Arc::new(AtomicBool::new(false));
        mgr.pane_cancels
            .insert(("pane-1".to_string(), 1), flag.clone());

        mgr.cancel_pane("pane-1");
        assert!(flag.load(Ordering::Relaxed));
        assert!(!mgr.pane_cancels.contains_key(&("pane-1".to_string(), 1)));
    }

    #[test]
    fn invalidate_also_removes_descendants() {
        let mgr = FolderSizeManager::new();
        insert_cached(&mgr, "D:\\Work", 100);
        insert_cached(&mgr, "D:\\Work\\Project", 60);
        insert_cached(&mgr, "D:\\Work\\Project\\Sub\\Deep", 20);
        insert_cached(&mgr, "D:\\Work\\Project2", 40);

        mgr.invalidate(&["D:\\Work\\Project".to_string()]);

        assert!(!mgr.cache.contains_key(&"d:\\work".to_string()));
        assert!(!mgr.cache.contains_key(&"d:\\work\\project".to_string()));
        assert!(!mgr.cache.contains_key(&"d:\\work\\project\\sub\\deep".to_string()));
        // Sibling with shared string prefix must NOT be evicted
        assert!(mgr.cache.contains_key(&"d:\\work\\project2".to_string()));
    }

    #[test]
    fn scans_started_before_an_invalidation_are_not_cached() {
        let mut log = InvalidationLog::default();
        let start = log.epoch;
        log.record(Some("d:\\work\\project\\sub".to_string()));
        assert!(log.touched_since("d:\\work\\project", start)); // ancestor
        assert!(log.touched_since("d:\\work\\project\\sub\\deep", start)); // descendant
        assert!(!log.touched_since("d:\\work\\project2", start));
        assert!(!log.touched_since("d:\\work\\project", log.epoch));
        for _ in 0..InvalidationLog::CAPACITY + 1 {
            log.record(Some("e:\\x".to_string()));
        }
        assert!(log.touched_since("d:\\unrelated", start)); // overflow is conservative
    }
}
