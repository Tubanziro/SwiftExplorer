\* Hand-written safety and reachability properties for undo_redo.
---- MODULE undo_redo_properties ----
EXTENDS undo_redo, Naturals

IdleStates == {
  "BIdle_U0_R0", "BIdle_U0_R1", "BIdle_U0_R2",
  "BIdle_U1_R0", "BIdle_U1_R1", "BIdle_U1_R2",
  "BIdle_U2_R0", "BIdle_U2_R1", "BIdle_U2_R2"
}
UndoingStates == {
  "BUndoing_U1_R0", "BUndoing_U1_R1", "BUndoing_U1_R2",
  "BUndoing_U2_R0", "BUndoing_U2_R1", "BUndoing_U2_R2"
}
RedoingStates == {
  "BRedoing_U0_R1", "BRedoing_U0_R2",
  "BRedoing_U1_R1", "BRedoing_U1_R2",
  "BRedoing_U2_R1", "BRedoing_U2_R2"
}
BusyStates == UndoingStates \cup RedoingStates

UndoCount(s) ==
  IF s \in {"BIdle_U0_R0", "BIdle_U0_R1", "BIdle_U0_R2", "BRedoing_U0_R1", "BRedoing_U0_R2"} THEN 0
  ELSE IF s \in {"BIdle_U1_R0", "BIdle_U1_R1", "BIdle_U1_R2", "BUndoing_U1_R0", "BUndoing_U1_R1", "BUndoing_U1_R2", "BRedoing_U1_R1", "BRedoing_U1_R2"} THEN 1
  ELSE 2

RedoCount(s) ==
  IF s \in {"BIdle_U0_R0", "BIdle_U1_R0", "BIdle_U2_R0", "BUndoing_U1_R0", "BUndoing_U2_R0"} THEN 0
  ELSE IF s \in {"BIdle_U0_R1", "BIdle_U1_R1", "BIdle_U2_R1", "BUndoing_U1_R1", "BUndoing_U2_R1", "BRedoing_U0_R1", "BRedoing_U1_R1", "BRedoing_U2_R1"} THEN 1
  ELSE 2

IdleWithUndo == {s \in IdleStates : UndoCount(s) > 0}
IdleWithRedo == {s \in IdleStates : RedoCount(s) > 0}
RedoEmptyStates == {s \in States : RedoCount(s) = 0}

\* Reachability checks (each MUST be violated by TLC)
neverUndoing == state \notin UndoingStates
neverRedoing == state \notin RedoingStates
neverCommitsUndo == ~(moved /\ outcome = "CommittedUndo")
neverCommitsRedo == ~(moved /\ outcome = "CommittedRedo")
neverReachesBothStacks == state /= "BIdle_U1_R1"

\* Safety invariants (each MUST hold across all reachable states)
BusyLockBlocksNewOperations ==
  (moved /\ previous \in BusyStates /\ event \in {"Record", "StartUndo", "StartRedo", "Clear"}) =>
    (state = previous /\ outcome = "None")

StartUndoOnlyWhenIdleWithItems ==
  (moved /\ outcome = "RunUndo") =>
    (previous \in IdleWithUndo /\ event = "StartUndo" /\ state \in UndoingStates)

StartRedoOnlyWhenIdleWithItems ==
  (moved /\ outcome = "RunRedo") =>
    (previous \in IdleWithRedo /\ event = "StartRedo" /\ state \in RedoingStates)

RecordClearsRedo ==
  (moved /\ previous \in IdleStates /\ event = "Record") =>
    state \in RedoEmptyStates

FinishErrPreservesStacks ==
  (moved /\ previous \in BusyStates /\ event = "FinishErr") =>
    (state \in IdleStates /\ UndoCount(state) = UndoCount(previous) /\ RedoCount(state) = RedoCount(previous))

CommittedUndoTransfersItem ==
  (moved /\ outcome = "CommittedUndo") =>
    (previous \in UndoingStates /\ state \in IdleStates /\ UndoCount(state) = UndoCount(previous) - 1)

CommittedRedoTransfersItem ==
  (moved /\ outcome = "CommittedRedo") =>
    (previous \in RedoingStates /\ state \in IdleStates /\ RedoCount(state) = RedoCount(previous) - 1)
====
