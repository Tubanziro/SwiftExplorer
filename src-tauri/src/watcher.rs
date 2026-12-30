use std::cell::{Cell, RefCell};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::Duration;

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

use crate::watcher_life::{WatcherEffect, WatcherEvent, WatcherHub, WatcherOutlet};
use crate::win32_util::normalize_win_path_key;

const DEBOUNCE_WINDOW: Duration = Duration::from_millis(180);
const RETRY_DELAY: Duration = Duration::from_secs(3);

enum Msg {
    SetDirs(AppHandle, Vec<String>),
    FsChange(PathBuf),
    /// Cooldown timer of `key` started by the emit with the given serial number
    CooldownElapsed(String, u64),
    /// Try again to watch directories that could not be watched
    Retry,
}

/// Watches the directories shown in the UI.
///
/// All state lives on one worker thread that is fed through a channel. `notify`'s Windows backend
/// calls its event handler on the very thread that must acknowledge `watch()` / `unwatch()`, so a
/// handler that waits for a lock held across `watch()` deadlocks. Here it only ever sends.
pub struct DirWatcherManager {
    tx: Sender<Msg>,
}

impl DirWatcherManager {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel();
        let worker_tx = tx.clone();
        std::thread::spawn(move || Worker::new(worker_tx).run(rx));
        Self { tx }
    }

    pub fn set_watched_dirs(&self, app: AppHandle, paths: Vec<String>) {
        let _ = self.tx.send(Msg::SetDirs(app, paths));
    }
}

struct Worker {
    tx: Sender<Msg>,
    hub: WatcherHub,
    app: RefCell<Option<AppHandle>>,
    watcher: RefCell<Option<RecommendedWatcher>>,
    /// Exact path handed to `notify` per key: `unwatch` needs the identical spelling
    watched_paths: RefCell<HashMap<String, PathBuf>>,
    /// Latest paths requested by the UI, per key
    desired: RefCell<HashMap<String, PathBuf>>,
    /// Serial number of the cooldown currently running per key
    cooldowns: RefCell<HashMap<String, u64>>,
    next_serial: Cell<u64>,
    failures: RefCell<Vec<WatcherEvent>>,
    retry_scheduled: Cell<bool>,
}

impl Worker {
    fn new(tx: Sender<Msg>) -> Self {
        Self {
            tx,
            hub: WatcherHub::default(),
            app: RefCell::new(None),
            watcher: RefCell::new(None),
            watched_paths: RefCell::new(HashMap::new()),
            desired: RefCell::new(HashMap::new()),
            cooldowns: RefCell::new(HashMap::new()),
            next_serial: Cell::new(0),
            failures: RefCell::new(Vec::new()),
            retry_scheduled: Cell::new(false),
        }
    }

    fn run(self, rx: Receiver<Msg>) {
        while let Ok(msg) = rx.recv() {
            match msg {
                Msg::SetDirs(app, paths) => {
                    *self.app.borrow_mut() = Some(app);
                    *self.desired.borrow_mut() = paths
                        .into_iter()
                        .filter(|p| !p.is_empty())
                        .map(PathBuf::from)
                        .map(|p| (normalize_win_path_key(&p), p))
                        .collect();
                    self.sync_dirs();
                }
                Msg::Retry => {
                    self.retry_scheduled.set(false);
                    self.sync_dirs();
                }
                Msg::FsChange(dir) => {
                    self.dispatch(WatcherEvent::FsChange(normalize_win_path_key(&dir)));
                }
                Msg::CooldownElapsed(key, serial) => {
                    // A timer from before an unwatch/rewatch must not end the new cooldown early
                    if self.cooldowns.borrow().get(&key) == Some(&serial) {
                        self.cooldowns.borrow_mut().remove(&key);
                        self.dispatch(WatcherEvent::CooldownElapsed(key));
                    }
                }
            }
        }
    }

    fn sync_dirs(&self) {
        let keys: BTreeSet<String> = self
            .desired
            .borrow()
            .iter()
            .filter(|(_, path)| path.is_dir())
            .map(|(key, _)| key.clone())
            .collect();
        self.dispatch(WatcherEvent::SetDirs(keys));
    }

    fn dispatch(&self, event: WatcherEvent) {
        self.hub.update(self, &event);
        let failures = std::mem::take(&mut *self.failures.borrow_mut());
        if failures.is_empty() {
            return;
        }
        for failure in failures {
            self.hub.update(self, &failure);
        }
        if !self.retry_scheduled.replace(true) {
            self.send_later(RETRY_DELAY, Msg::Retry);
        }
    }

    fn send_later(&self, delay: Duration, msg: Msg) {
        let tx = self.tx.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay).await;
            let _ = tx.send(msg);
        });
    }

    fn create_watcher(&self) -> notify::Result<RecommendedWatcher> {
        let tx = self.tx.clone();
        notify::recommended_watcher(move |res: notify::Result<Event>| {
            let Ok(event) = res else {
                return;
            };
            let dirs: HashSet<&Path> = event.paths.iter().filter_map(|p| p.parent()).collect();
            for dir in dirs {
                let _ = tx.send(Msg::FsChange(dir.to_path_buf()));
            }
        })
    }
}

impl WatcherOutlet for Worker {
    fn apply(&self, effect: WatcherEffect) {
        match effect {
            WatcherEffect::InitWatcher => match self.create_watcher() {
                Ok(w) => *self.watcher.borrow_mut() = Some(w),
                Err(_) => self.failures.borrow_mut().push(WatcherEvent::InitFailed),
            },
            WatcherEffect::Watch(key) => {
                let path = self.desired.borrow().get(&key).cloned();
                let watched = match (self.watcher.borrow_mut().as_mut(), &path) {
                    (Some(w), Some(p)) => w.watch(p, RecursiveMode::NonRecursive).is_ok(),
                    _ => false,
                };
                match path {
                    Some(p) if watched => {
                        self.watched_paths.borrow_mut().insert(key, p);
                    }
                    _ => self
                        .failures
                        .borrow_mut()
                        .push(WatcherEvent::WatchFailed(key)),
                }
            }
            WatcherEffect::Unwatch(key) => {
                self.cooldowns.borrow_mut().remove(&key);
                if let (Some(w), Some(path)) = (
                    self.watcher.borrow_mut().as_mut(),
                    self.watched_paths.borrow_mut().remove(&key),
                ) {
                    let _ = w.unwatch(&path);
                }
            }
            WatcherEffect::EmitChanged(key) => {
                // Report the spelling the UI currently uses
                let dir = self
                    .desired
                    .borrow()
                    .get(&key)
                    .or(self.watched_paths.borrow().get(&key))
                    .map(|p| p.to_string_lossy().to_string());
                if let (Some(app), Some(dir)) = (self.app.borrow().as_ref(), dir) {
                    let _ = app.emit("dir-changed", dir);
                }
                // Trailing-edge cooldown timer so bursts during the cooldown are never lost
                let serial = self.next_serial.get() + 1;
                self.next_serial.set(serial);
                self.cooldowns.borrow_mut().insert(key.clone(), serial);
                self.send_later(DEBOUNCE_WINDOW, Msg::CooldownElapsed(key, serial));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::win32_util::{remove_dir_all_force, unique_temp_token};

    /// Regression test for the lock inversion between `watch()` and the notify event handler.
    #[test]
    fn switching_directories_during_fs_activity_does_not_deadlock() {
        let base = std::env::temp_dir().join(format!("swift_watch_{}", unique_temp_token()));
        let dirs = [base.join("a"), base.join("b")];
        for d in &dirs {
            std::fs::create_dir_all(d).unwrap();
        }
        let (tx, rx) = mpsc::channel();
        let worker = Worker::new(tx.clone());
        let (done_tx, done_rx) = mpsc::channel();
        let run_dirs = dirs.clone();
        std::thread::spawn(move || {
            for i in 0..60 {
                let d = &run_dirs[i % 2];
                *worker.desired.borrow_mut() =
                    [(normalize_win_path_key(d), d.clone())].into_iter().collect();
                worker.sync_dirs();
                while let Ok(Msg::FsChange(dir)) = rx.try_recv() {
                    worker.dispatch(WatcherEvent::FsChange(normalize_win_path_key(&dir)));
                }
            }
            let last = normalize_win_path_key(&run_dirs[1]);
            let _ = done_tx.send(worker.hub.snapshot().watched.contains(&last));
        });
        for i in 0..400 {
            let _ = std::fs::write(dirs[i % 2].join(format!("{i}.txt")), b"x");
        }
        let ok = done_rx
            .recv_timeout(Duration::from_secs(20))
            .expect("watcher deadlocked");
        assert!(ok);
        let _ = remove_dir_all_force(&base);
    }
}
