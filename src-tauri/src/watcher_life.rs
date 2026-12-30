use std::collections::BTreeSet;

#[cfg(feature = "loom")]
use loom::sync::Mutex;
#[cfg(not(feature = "loom"))]
use std::sync::Mutex;

#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct WatcherLife {
    pub initialized: bool,
    pub watched: BTreeSet<String>,
    pub cooldown: BTreeSet<String>,
    pub pending: BTreeSet<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum WatcherEvent {
    SetDirs(BTreeSet<String>),
    FsChange(String),
    CooldownElapsed(String),
    /// The OS refused to watch this directory: forget it so a later `SetDirs` tries again
    WatchFailed(String),
    /// The watcher itself could not be created: start over on the next `SetDirs`
    InitFailed,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum WatcherEffect {
    InitWatcher,
    Unwatch(String),
    Watch(String),
    EmitChanged(String),
}

pub fn step(state: &WatcherLife, event: &WatcherEvent) -> (WatcherLife, Vec<WatcherEffect>) {
    let mut next = state.clone();
    let mut effects = Vec::new();

    match event {
        WatcherEvent::SetDirs(desired) => {
            if !next.initialized {
                next.initialized = true;
                effects.push(WatcherEffect::InitWatcher);
            }
            let to_remove: Vec<String> = next.watched.difference(desired).cloned().collect();
            for dir in to_remove {
                next.watched.remove(&dir);
                next.cooldown.remove(&dir);
                next.pending.remove(&dir);
                effects.push(WatcherEffect::Unwatch(dir));
            }
            let to_add: Vec<String> = desired.difference(&next.watched).cloned().collect();
            for dir in to_add {
                next.watched.insert(dir.clone());
                effects.push(WatcherEffect::Watch(dir));
            }
        }
        WatcherEvent::FsChange(dir) => {
            if next.initialized && next.watched.contains(dir) {
                if !next.cooldown.contains(dir) {
                    next.cooldown.insert(dir.clone());
                    next.pending.remove(dir);
                    effects.push(WatcherEffect::EmitChanged(dir.clone()));
                } else {
                    // Trailing-edge debounce: remember that changes happened during cooldown
                    next.pending.insert(dir.clone());
                }
            }
        }
        WatcherEvent::CooldownElapsed(dir) => {
            if next.pending.remove(dir) && next.initialized && next.watched.contains(dir) {
                // Fire trailing-edge notification and keep in cooldown for one more window
                next.cooldown.insert(dir.clone());
                effects.push(WatcherEffect::EmitChanged(dir.clone()));
            } else {
                next.cooldown.remove(dir);
            }
        }
        WatcherEvent::WatchFailed(dir) => {
            next.watched.remove(dir);
            next.cooldown.remove(dir);
            next.pending.remove(dir);
        }
        WatcherEvent::InitFailed => next = WatcherLife::default(),
    }

    (next, effects)
}

pub trait WatcherOutlet {
    fn apply(&self, effect: WatcherEffect);
}

#[derive(Default)]
pub struct WatcherHub {
    state: Mutex<WatcherLife>,
}

impl WatcherHub {
    pub fn update(&self, outlet: &impl WatcherOutlet, event: &WatcherEvent) -> Vec<WatcherEffect> {
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let (next, effects) = step(&guard, event);
        *guard = next;
        for fx in &effects {
            outlet.apply(fx.clone());
        }
        effects
    }

    #[allow(dead_code)]
    pub fn snapshot(&self) -> WatcherLife {
        self.state.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::explore::{explore_with_effects, unreachable_goal, EffectInvariant, Invariant};

    fn set(items: &[&str]) -> BTreeSet<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    fn all_events(_state: &WatcherLife) -> Vec<WatcherEvent> {
        vec![
            WatcherEvent::SetDirs(set(&[])),
            WatcherEvent::SetDirs(set(&["A"])),
            WatcherEvent::SetDirs(set(&["B"])),
            WatcherEvent::SetDirs(set(&["A", "B"])),
            WatcherEvent::FsChange("A".to_string()),
            WatcherEvent::FsChange("B".to_string()),
            WatcherEvent::CooldownElapsed("A".to_string()),
            WatcherEvent::CooldownElapsed("B".to_string()),
            WatcherEvent::WatchFailed("A".to_string()),
            WatcherEvent::WatchFailed("B".to_string()),
            WatcherEvent::InitFailed,
        ]
    }

    fn invariants() -> Vec<Invariant<WatcherLife>> {
        vec![
            ("uninitialized_has_no_watches_or_cooldown", |s| {
                s.initialized
                    || (s.watched.is_empty() && s.cooldown.is_empty() && s.pending.is_empty())
            }),
            ("cooldown_is_subset_of_watched", |s| {
                s.cooldown.is_subset(&s.watched)
            }),
            ("pending_is_subset_of_cooldown", |s| {
                s.pending.is_subset(&s.cooldown)
            }),
        ]
    }

    fn effect_invariants() -> Vec<EffectInvariant<WatcherLife, WatcherEvent, Vec<WatcherEffect>>> {
        vec![
            ("init_happens_only_once_from_uninit", |prev, ev, next, fx| {
                let emitted_init = fx.iter().any(|e| matches!(e, WatcherEffect::InitWatcher));
                if emitted_init {
                    !prev.initialized && next.initialized
                } else if *ev == WatcherEvent::InitFailed {
                    !next.initialized && fx.is_empty()
                } else {
                    prev.initialized == next.initialized
                }
            }),
            (
                "emit_only_for_watched_dir_on_fs_or_trailing_cooldown",
                |prev, ev, next, fx| {
                    for e in fx {
                        if let WatcherEffect::EmitChanged(d) = e {
                            let ok_fs = prev.initialized
                                && prev.watched.contains(d)
                                && !prev.cooldown.contains(d)
                                && next.cooldown.contains(d)
                                && *ev == WatcherEvent::FsChange(d.clone());
                            let ok_trailing = prev.initialized
                                && prev.watched.contains(d)
                                && prev.pending.contains(d)
                                && !next.pending.contains(d)
                                && next.cooldown.contains(d)
                                && *ev == WatcherEvent::CooldownElapsed(d.clone());
                            if !ok_fs && !ok_trailing {
                                return false;
                            }
                        }
                    }
                    true
                },
            ),
            ("cooldown_records_pending_without_immediate_emit", |prev, ev, next, fx| {
                if let WatcherEvent::FsChange(d) = ev {
                    if prev.cooldown.contains(d) {
                        return fx.is_empty() && next.pending.contains(d);
                    }
                }
                true
            }),
            ("no_redundant_watch_or_unwatch", |prev, _, next, fx| {
                for e in fx {
                    match e {
                        WatcherEffect::Watch(d)
                            if prev.watched.contains(d) || !next.watched.contains(d) =>
                        {
                            return false;
                        }
                        WatcherEffect::Unwatch(d)
                            if !prev.watched.contains(d) || next.watched.contains(d) =>
                        {
                            return false;
                        }
                        _ => {}
                    }
                }
                true
            }),
        ]
    }

    #[test]
    fn exhaustive_bfs_verifies_all_dir_watcher_invariants() {
        let graph = explore_with_effects(
            &[WatcherLife::default()],
            all_events,
            step,
            &invariants(),
            &effect_invariants(),
        )
        .unwrap_or_else(|v| panic!("{}", v.describe()));

        // 1 uninit + 4^2 = 16 initialized states (unwatched | watched | cooling | cooling+pending per dir)
        assert_eq!(graph.states.len(), 17);

        let stuck = unreachable_goal(
            &graph,
            |s| s.initialized,
            |s| s.watched.is_empty() && s.cooldown.is_empty() && s.pending.is_empty(),
            |e| matches!(e, WatcherEvent::SetDirs(d) if d.is_empty()),
        );
        assert!(stuck.is_empty(), "Cannot clear all watched dirs cleanly");
    }

    #[test]
    fn failed_watch_or_init_is_retried_by_the_next_sync() {
        let (s1, _) = step(&WatcherLife::default(), &WatcherEvent::SetDirs(set(&["A"])));
        let (s2, fx2) = step(&s1, &WatcherEvent::WatchFailed("A".into()));
        assert!(fx2.is_empty() && s2.watched.is_empty());
        let (_, fx3) = step(&s2, &WatcherEvent::SetDirs(set(&["A"])));
        assert_eq!(fx3, vec![WatcherEffect::Watch("A".into())]);

        let (s4, _) = step(&s1, &WatcherEvent::InitFailed);
        assert_eq!(s4, WatcherLife::default());
        let (_, fx5) = step(&s4, &WatcherEvent::SetDirs(set(&["A"])));
        assert_eq!(
            fx5,
            vec![WatcherEffect::InitWatcher, WatcherEffect::Watch("A".into())]
        );
    }

    #[test]
    fn unwatching_directory_clears_cooldown_and_blocks_subsequent_emits() {
        let s0 = WatcherLife::default();
        let (s1, fx1) = step(&s0, &WatcherEvent::SetDirs(set(&["A"])));
        assert_eq!(
            fx1,
            vec![WatcherEffect::InitWatcher, WatcherEffect::Watch("A".into())]
        );
        let (s2, fx2) = step(&s1, &WatcherEvent::FsChange("A".into()));
        assert_eq!(fx2, vec![WatcherEffect::EmitChanged("A".into())]);
        let (s3, fx3) = step(&s2, &WatcherEvent::FsChange("A".into()));
        assert!(fx3.is_empty());
        assert!(s3.pending.contains("A"));
        // Trailing-edge flush on cooldown elapsed
        let (s3b, fx3b) = step(&s3, &WatcherEvent::CooldownElapsed("A".into()));
        assert_eq!(fx3b, vec![WatcherEffect::EmitChanged("A".into())]);
        assert!(!s3b.pending.contains("A"));

        let (s4, fx4) = step(&s3b, &WatcherEvent::SetDirs(set(&[])));
        assert_eq!(fx4, vec![WatcherEffect::Unwatch("A".into())]);
        assert!(s4.cooldown.is_empty());
        assert!(s4.pending.is_empty());
        let (_, fx5) = step(&s4, &WatcherEvent::FsChange("A".into()));
        assert!(fx5.is_empty());
    }
}

#[cfg(all(test, feature = "loom"))]
mod loom_tests {
    use super::*;
    use loom::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };

    struct CheckingOutlet {
        unwatched_a: AtomicBool,
        emitted_a_after_unwatch: AtomicBool,
    }

    impl CheckingOutlet {
        fn new() -> Self {
            Self {
                unwatched_a: AtomicBool::new(false),
                emitted_a_after_unwatch: AtomicBool::new(false),
            }
        }
    }

    impl WatcherOutlet for CheckingOutlet {
        fn apply(&self, effect: WatcherEffect) {
            match effect {
                WatcherEffect::Unwatch(d) if d == "a" => {
                    self.unwatched_a.store(true, Ordering::SeqCst);
                }
                WatcherEffect::EmitChanged(d)
                    if d == "a" && self.unwatched_a.load(Ordering::SeqCst) =>
                {
                    self.emitted_a_after_unwatch.store(true, Ordering::SeqCst);
                }
                _ => {}
            }
        }
    }

    #[test]
    fn loom_unwatch_and_fs_change_never_emit_after_unwatch() {
        loom::model(|| {
            let hub = Arc::new(WatcherHub::default());
            let outlet = Arc::new(CheckingOutlet::new());
            let mut initial = BTreeSet::new();
            initial.insert("a".to_string());
            hub.update(&*outlet, &WatcherEvent::SetDirs(initial));

            let fs_thread = {
                let (hub, outlet) = (hub.clone(), outlet.clone());
                loom::thread::spawn(move || {
                    hub.update(&*outlet, &WatcherEvent::FsChange("a".to_string()));
                })
            };

            hub.update(&*outlet, &WatcherEvent::SetDirs(BTreeSet::new()));
            fs_thread.join().unwrap();

            assert!(!outlet.emitted_a_after_unwatch.load(Ordering::SeqCst));
            assert!(hub.snapshot().watched.is_empty());
        });
    }
}
