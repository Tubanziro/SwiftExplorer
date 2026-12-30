\* Hand-written safety and reachability properties for dir_watcher.
\* State names are A<status>_B<status> with status Off | Ready | Cool | Pend.
---- MODULE dir_watcher_properties ----
EXTENDS dir_watcher

ReadyA == {"AReady_BOff", "AReady_BReady", "AReady_BCool", "AReady_BPend"}
CoolA == {"ACool_BOff", "ACool_BReady", "ACool_BCool", "ACool_BPend"}
PendA == {"APend_BOff", "APend_BReady", "APend_BCool", "APend_BPend"}
ReadyB == {"AOff_BReady", "AReady_BReady", "ACool_BReady", "APend_BReady"}
CoolB == {"AOff_BCool", "AReady_BCool", "ACool_BCool", "APend_BCool"}
PendB == {"AOff_BPend", "AReady_BPend", "ACool_BPend", "APend_BPend"}

\* Reachability checks (each MUST be violated by TLC)
neverInitOnly == ~(moved /\ outcome = "InitOnly")
neverEmitsA == ~(moved /\ outcome = "EmitA")
neverEmitsB == ~(moved /\ outcome = "EmitB")
neverBothCool == state /= "ACool_BCool"
neverBothPending == state /= "APend_BPend"
neverTrailingEmit == ~(moved /\ outcome = "EmitA" /\ event = "CooldownA")
neverReconciles == ~(moved /\ outcome = "Reconciled")

\* Safety invariants (each MUST hold across all reachable states)
InitHappensAtMostOnce ==
  (moved /\ outcome \in {"InitOnly", "InitAndWatch"}) =>
    (previous = "Uninit" /\ state /= "Uninit")

UninitOnlyAfterInitFailure ==
  (moved /\ previous /= "Uninit" /\ state = "Uninit") => event = "InitFail"

EmitAOnlyOnLeadingOrTrailingEdge ==
  (moved /\ outcome = "EmitA") =>
    /\ state \in CoolA
    /\ \/ (event = "FsChangeA" /\ previous \in ReadyA)
       \/ (event = "CooldownA" /\ previous \in PendA)

EmitBOnlyOnLeadingOrTrailingEdge ==
  (moved /\ outcome = "EmitB") =>
    /\ state \in CoolB
    /\ \/ (event = "FsChangeB" /\ previous \in ReadyB)
       \/ (event = "CooldownB" /\ previous \in PendB)

CooldownBlocksDuplicateEmit ==
  /\ (moved /\ event = "FsChangeA" /\ previous \in (CoolA \cup PendA)) =>
       (state \in PendA /\ outcome = "None")
  /\ (moved /\ event = "FsChangeB" /\ previous \in (CoolB \cup PendB)) =>
       (state \in PendB /\ outcome = "None")

PendingChangeIsNeverLost ==
  /\ (moved /\ event = "CooldownA" /\ previous \in PendA) => outcome = "EmitA"
  /\ (moved /\ event = "CooldownB" /\ previous \in PendB) => outcome = "EmitB"

UninitNeverEmits ==
  (moved /\ previous = "Uninit") => outcome \notin {"EmitA", "EmitB"}

UnwatchingClearsCooldown ==
  (moved /\ event = "SetEmpty") => state = "AOff_BOff"

FailedWatchIsForgotten ==
  /\ (moved /\ event = "WatchFailA") => state \notin (ReadyA \cup CoolA \cup PendA)
  /\ (moved /\ event = "WatchFailB") => state \notin (ReadyB \cup CoolB \cup PendB)
====
