\* Hand-written safety and reachability properties for folder_size_job.
---- MODULE folder_size_job_properties ----
EXTENDS folder_size_job

\* Reachability checks (each MUST be violated by TLC)
neverRuns == state /= "Running"
neverDone == state /= "Done"
neverEmits == ~(moved /\ outcome = "EmitResult")
neverSupersedes == ~(moved /\ outcome = "StartSupersede")
neverCancels == ~(moved /\ outcome = "CancelWorker")

\* Safety invariants (each MUST hold across all reachable states)
EmitOnlyWhileRunningCurrent ==
  (moved /\ outcome = "EmitResult") =>
    (previous = "Running" /\ state = "Running" /\ event = "EmitCurrent")

StaleEventsNeverMutate ==
  (moved /\ event \in {"RequestStale", "EmitStale", "CompleteStale"}) =>
    (state = previous /\ outcome = "None")

SupersedeAlwaysCancelsPrevious ==
  (moved /\ previous = "Running" /\ event = "RequestNew") =>
    (state = "Running" /\ outcome = "StartSupersede")

FreshStartOnlyFromNonRunning ==
  (moved /\ outcome = "StartFresh") =>
    (previous \in {"Idle", "Done"} /\ event = "RequestNew" /\ state = "Running")

CancelOnlyFromRunningToIdle ==
  (moved /\ outcome = "CancelWorker") =>
    (previous = "Running" /\ event = "Cancel" /\ state = "Idle")

DoneOnlyEnteredByCompleteCurrent ==
  (moved /\ state = "Done" /\ previous /= "Done") =>
    (previous = "Running" /\ event = "CompleteCurrent" /\ outcome = "None")
====
