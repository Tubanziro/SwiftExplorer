#[cfg(feature = "loom")]
use loom::sync::Mutex;
#[cfg(not(feature = "loom"))]
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum JobPhase {
    Idle,
    Running(u64),
    Done(u64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FolderSizeJob {
    pub phase: JobPhase,
    pub latest_req: u64,
}

impl Default for FolderSizeJob {
    fn default() -> Self {
        Self {
            phase: JobPhase::Idle,
            latest_req: 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum JobEvent {
    Request(u64),
    EmitProgress(u64),
    Complete(u64),
    Cancel,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum JobEffect {
    StartWorker {
        req_id: u64,
        cancel_prev: Option<u64>,
    },
    CancelWorker(u64),
    EmitResult(u64),
}

pub fn step(state: FolderSizeJob, event: JobEvent) -> (FolderSizeJob, Option<JobEffect>) {
    use JobEvent::*;
    use JobPhase::*;

    match (state.phase, event) {
        (Idle | Done(_), Request(r)) if r > state.latest_req => (
            FolderSizeJob {
                phase: Running(r),
                latest_req: r,
            },
            Some(JobEffect::StartWorker {
                req_id: r,
                cancel_prev: None,
            }),
        ),
        (Running(prev), Request(r)) if r > state.latest_req => (
            FolderSizeJob {
                phase: Running(r),
                latest_req: r,
            },
            Some(JobEffect::StartWorker {
                req_id: r,
                cancel_prev: Some(prev),
            }),
        ),
        (Running(cur), EmitProgress(r)) if cur == r => (state, Some(JobEffect::EmitResult(r))),
        (Running(cur), Complete(r)) if cur == r => (
            FolderSizeJob {
                phase: Done(cur),
                ..state
            },
            None,
        ),
        (Running(cur), Cancel) => (
            FolderSizeJob {
                phase: Idle,
                ..state
            },
            Some(JobEffect::CancelWorker(cur)),
        ),
        _ => (state, None),
    }
}

pub trait FolderSizeOutlet {
    fn apply(&self, effect: JobEffect);
}

pub struct FolderSizeHub {
    state: Mutex<FolderSizeJob>,
}

impl Default for FolderSizeHub {
    fn default() -> Self {
        Self {
            state: Mutex::new(FolderSizeJob::default()),
        }
    }
}

impl FolderSizeHub {
    pub fn update(&self, outlet: &impl FolderSizeOutlet, event: JobEvent) -> (JobPhase, JobPhase) {
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let before = guard.phase;
        let (next, effect) = step(*guard, event);
        *guard = next;
        if let Some(fx) = effect {
            outlet.apply(fx);
        }
        (before, next.phase)
    }

    #[allow(dead_code)]
    pub fn snapshot(&self) -> FolderSizeJob {
        *self.state.lock().unwrap_or_else(|p| p.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::explore::{explore_with_effects, unreachable_goal, EffectInvariant, Invariant};

    const MAX_REQ: u64 = 3;

    fn events_for(state: &FolderSizeJob) -> Vec<JobEvent> {
        let mut out = vec![JobEvent::Cancel];
        for r in 0..=MAX_REQ {
            if r <= state.latest_req || state.latest_req < MAX_REQ {
                out.push(JobEvent::Request(r));
            }
            out.push(JobEvent::EmitProgress(r));
            out.push(JobEvent::Complete(r));
        }
        out
    }

    fn invariants() -> Vec<Invariant<FolderSizeJob>> {
        vec![(
            "active_or_done_req_matches_latest_positive",
            |s: &FolderSizeJob| match s.phase {
                JobPhase::Idle => true,
                JobPhase::Running(r) | JobPhase::Done(r) => r > 0 && r == s.latest_req,
            },
        )]
    }

    fn effect_invariants() -> Vec<EffectInvariant<FolderSizeJob, JobEvent, Option<JobEffect>>> {
        vec![
            (
                "latest_req_is_monotonic",
                |prev, _, next, _| next.latest_req >= prev.latest_req,
            ),
            (
                "emit_only_for_current_running_request",
                |prev, ev, next, fx| match fx {
                    Some(JobEffect::EmitResult(r)) => {
                        prev.phase == JobPhase::Running(*r)
                            && *ev == JobEvent::EmitProgress(*r)
                            && next == prev
                    }
                    _ => true,
                },
            ),
            (
                "stale_request_never_mutates_or_emits",
                |prev, ev, next, fx| match ev {
                    JobEvent::Request(r) if *r <= prev.latest_req => next == prev && fx.is_none(),
                    _ => true,
                },
            ),
            (
                "supersede_always_cancels_previous_running_worker",
                |prev, ev, next, fx| match (prev.phase, ev) {
                    (JobPhase::Running(old), JobEvent::Request(r)) if *r > prev.latest_req => {
                        next.phase == JobPhase::Running(*r)
                            && *fx
                                == Some(JobEffect::StartWorker {
                                    req_id: *r,
                                    cancel_prev: Some(old),
                                })
                    }
                    _ => true,
                },
            ),
            (
                "cancel_effect_only_from_running_to_idle",
                |prev, ev, next, fx| match fx {
                    Some(JobEffect::CancelWorker(r)) => {
                        prev.phase == JobPhase::Running(*r)
                            && *ev == JobEvent::Cancel
                            && next.phase == JobPhase::Idle
                    }
                    _ => true,
                },
            ),
            (
                "done_entered_only_by_matching_complete",
                |prev, ev, next, fx| {
                    if let JobPhase::Done(r) = next.phase {
                        if prev.phase != next.phase {
                            return prev.phase == JobPhase::Running(r)
                                && *ev == JobEvent::Complete(r)
                                && fx.is_none();
                        }
                    }
                    true
                },
            ),
        ]
    }

    #[test]
    fn exhaustive_bfs_verifies_all_folder_size_job_invariants() {
        let graph = explore_with_effects(
            &[FolderSizeJob::default()],
            events_for,
            |s, e| step(*s, *e),
            &invariants(),
            &effect_invariants(),
        )
        .unwrap_or_else(|v| panic!("{}", v.describe()));

        assert!(graph.states.len() >= 10);
        assert!(graph
            .states
            .keys()
            .any(|s| matches!(s.phase, JobPhase::Running(_))));
        assert!(graph
            .states
            .keys()
            .any(|s| matches!(s.phase, JobPhase::Done(_))));
        assert!(graph
            .states
            .keys()
            .any(|s| s.phase == JobPhase::Idle && s.latest_req > 0));

        // Every Running state must be able to reach Idle via Cancel
        let stuck = unreachable_goal(
            &graph,
            |s| matches!(s.phase, JobPhase::Running(_)),
            |s| s.phase == JobPhase::Idle,
            |e| matches!(e, JobEvent::Cancel),
        );
        assert!(stuck.is_empty(), "Running state cannot return to Idle");
    }

    #[test]
    fn stale_worker_progress_after_supersede_is_dropped() {
        let (s1, fx1) = step(FolderSizeJob::default(), JobEvent::Request(1));
        assert_eq!(
            fx1,
            Some(JobEffect::StartWorker {
                req_id: 1,
                cancel_prev: None
            })
        );
        let (s2, fx2) = step(s1, JobEvent::Request(2));
        assert_eq!(
            fx2,
            Some(JobEffect::StartWorker {
                req_id: 2,
                cancel_prev: Some(1)
            })
        );
        let (s3, fx3) = step(s2, JobEvent::EmitProgress(1));
        assert_eq!(s3, s2);
        assert_eq!(fx3, None);
        let (s4, fx4) = step(s3, JobEvent::Complete(1));
        assert_eq!(s4, s2);
        assert_eq!(fx4, None);
    }

    #[test]
    fn stale_worker_progress_after_cancel_is_dropped() {
        let (s1, _) = step(FolderSizeJob::default(), JobEvent::Request(1));
        let (s2, fx2) = step(s1, JobEvent::Cancel);
        assert_eq!(s2.phase, JobPhase::Idle);
        assert_eq!(fx2, Some(JobEffect::CancelWorker(1)));
        let (s3, fx3) = step(s2, JobEvent::EmitProgress(1));
        assert_eq!(s3, s2);
        assert_eq!(fx3, None);
    }
}

#[cfg(all(test, feature = "loom"))]
mod loom_tests {
    use super::*;
    use loom::sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    };

    struct RecordingOutlet {
        cancelled_req1: AtomicBool,
        emitted_after_cancel: AtomicBool,
        last_emitted: AtomicU64,
    }

    impl RecordingOutlet {
        fn new() -> Self {
            Self {
                cancelled_req1: AtomicBool::new(false),
                emitted_after_cancel: AtomicBool::new(false),
                last_emitted: AtomicU64::new(0),
            }
        }
    }

    impl FolderSizeOutlet for RecordingOutlet {
        fn apply(&self, effect: JobEffect) {
            match effect {
                JobEffect::StartWorker {
                    cancel_prev: Some(1),
                    ..
                }
                | JobEffect::CancelWorker(1) => {
                    self.cancelled_req1.store(true, Ordering::SeqCst);
                }
                JobEffect::EmitResult(1) => {
                    if self.cancelled_req1.load(Ordering::SeqCst) {
                        self.emitted_after_cancel.store(true, Ordering::SeqCst);
                    }
                    self.last_emitted.store(1, Ordering::SeqCst);
                }
                JobEffect::EmitResult(r) => {
                    self.last_emitted.store(r, Ordering::SeqCst);
                }
                _ => {}
            }
        }
    }

    #[test]
    fn loom_supersede_never_allows_stale_emit_after_cancel() {
        loom::model(|| {
            let hub = Arc::new(FolderSizeHub::default());
            let outlet = Arc::new(RecordingOutlet::new());
            hub.update(&*outlet, JobEvent::Request(1));

            let worker = {
                let (hub, outlet) = (hub.clone(), outlet.clone());
                loom::thread::spawn(move || {
                    hub.update(&*outlet, JobEvent::EmitProgress(1));
                    hub.update(&*outlet, JobEvent::Complete(1));
                })
            };

            hub.update(&*outlet, JobEvent::Request(2));
            worker.join().unwrap();

            assert!(!outlet.emitted_after_cancel.load(Ordering::SeqCst));
            assert_eq!(hub.snapshot().phase, JobPhase::Running(2));
            assert_eq!(hub.snapshot().latest_req, 2);
        });
    }

    #[test]
    fn loom_cancel_never_allows_stale_emit_after_cancel() {
        loom::model(|| {
            let hub = Arc::new(FolderSizeHub::default());
            let outlet = Arc::new(RecordingOutlet::new());
            hub.update(&*outlet, JobEvent::Request(1));

            let worker = {
                let (hub, outlet) = (hub.clone(), outlet.clone());
                loom::thread::spawn(move || {
                    hub.update(&*outlet, JobEvent::EmitProgress(1));
                    hub.update(&*outlet, JobEvent::Complete(1));
                })
            };

            hub.update(&*outlet, JobEvent::Cancel);
            worker.join().unwrap();

            assert!(!outlet.emitted_after_cancel.load(Ordering::SeqCst));
            let phase = hub.snapshot().phase;
            assert!(matches!(phase, JobPhase::Idle | JobPhase::Done(1)));
        });
    }
}
