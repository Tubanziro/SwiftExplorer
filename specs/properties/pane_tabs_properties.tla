\* Hand-written safety and reachability properties for pane_tabs.
---- MODULE pane_tabs_properties ----
EXTENDS pane_tabs, Naturals

UnpinnedCount(s) ==
  IF s \in {"U0_P1_AP_D0_C0", "U0_P1_AP_D0_C1", "U0_P2_AP_D0_C0", "U0_P2_AP_D0_C1"} THEN 0
  ELSE IF s \in {
    "U1_P0_AU_D0_C0", "U1_P0_AU_D0_C1",
    "U1_P1_AU_D0_C0", "U1_P1_AU_D0_C1", "U1_P1_AU_D1_C0", "U1_P1_AU_D1_C1",
    "U1_P1_AP_D0_C0", "U1_P1_AP_D0_C1", "U1_P1_AP_D1_C0", "U1_P1_AP_D1_C1",
    "U1_P2_AU_D0_C0", "U1_P2_AU_D0_C1", "U1_P2_AU_D1_C0", "U1_P2_AU_D1_C1",
    "U1_P2_AP_D0_C0", "U1_P2_AP_D0_C1", "U1_P2_AP_D1_C0", "U1_P2_AP_D1_C1"
  } THEN 1
  ELSE 2

PinnedCount(s) ==
  IF s \in {"U1_P0_AU_D0_C0", "U1_P0_AU_D0_C1", "U2_P0_AU_D0_C0", "U2_P0_AU_D0_C1", "U2_P0_AU_D1_C0", "U2_P0_AU_D1_C1"} THEN 0
  ELSE IF s \in {
    "U0_P1_AP_D0_C0", "U0_P1_AP_D0_C1",
    "U1_P1_AU_D0_C0", "U1_P1_AU_D0_C1", "U1_P1_AU_D1_C0", "U1_P1_AU_D1_C1",
    "U1_P1_AP_D0_C0", "U1_P1_AP_D0_C1", "U1_P1_AP_D1_C0", "U1_P1_AP_D1_C1",
    "U2_P1_AU_D0_C0", "U2_P1_AU_D0_C1", "U2_P1_AU_D1_C0", "U2_P1_AU_D1_C1",
    "U2_P1_AP_D0_C0", "U2_P1_AP_D0_C1", "U2_P1_AP_D1_C0", "U2_P1_AP_D1_C1"
  } THEN 1
  ELSE 2

TotalTabs(s) == UnpinnedCount(s) + PinnedCount(s)

ActiveIsPinned(s) ==
  s \in {
    "U0_P1_AP_D0_C0", "U0_P1_AP_D0_C1",
    "U0_P2_AP_D0_C0", "U0_P2_AP_D0_C1",
    "U1_P1_AP_D0_C0", "U1_P1_AP_D0_C1", "U1_P1_AP_D1_C0", "U1_P1_AP_D1_C1",
    "U1_P2_AP_D0_C0", "U1_P2_AP_D0_C1", "U1_P2_AP_D1_C0", "U1_P2_AP_D1_C1",
    "U2_P1_AP_D0_C0", "U2_P1_AP_D0_C1", "U2_P1_AP_D1_C0", "U2_P1_AP_D1_C1"
  }

HasClosed(s) ==
  s \in {
    "U0_P1_AP_D0_C1", "U0_P2_AP_D0_C1",
    "U1_P0_AU_D0_C1",
    "U1_P1_AU_D0_C1", "U1_P1_AU_D1_C1", "U1_P1_AP_D0_C1", "U1_P1_AP_D1_C1",
    "U1_P2_AU_D0_C1", "U1_P2_AU_D1_C1", "U1_P2_AP_D0_C1", "U1_P2_AP_D1_C1",
    "U2_P0_AU_D0_C1", "U2_P0_AU_D1_C1",
    "U2_P1_AU_D0_C1", "U2_P1_AU_D1_C1", "U2_P1_AP_D0_C1", "U2_P1_AP_D1_C1"
  }

\* Reachability checks (each MUST be violated by TLC)
neverBlocksPinned == ~(moved /\ outcome = "BlockedPinned")
neverBlocksLast == ~(moved /\ outcome = "BlockedLast")
neverCloses == ~(moved /\ outcome = "Closed")
neverReopens == ~(moved /\ outcome = "Reopened")
neverDedups == ~(moved /\ outcome = "Deduped")

\* Safety invariants (each MUST hold across all reachable states)
NeverEmpty ==
  TotalTabs(state) >= 1

ActiveTabAlwaysValid ==
  (ActiveIsPinned(state) => PinnedCount(state) >= 1) /\
  (~ActiveIsPinned(state) => UnpinnedCount(state) >= 1)

PinnedTabProtectedFromNormalClose ==
  (moved /\ ActiveIsPinned(previous) /\ event = "CloseActive") =>
    (state = previous /\ outcome = "BlockedPinned")

LastTabProtectedFromAllCloses ==
  (moved /\ TotalTabs(previous) = 1 /\ event \in {"CloseActive", "CloseActiveForce"}) =>
    (state = previous /\ outcome \in {"BlockedLast", "BlockedPinned"})

CloseRecordsClosedHistory ==
  (moved /\ outcome = "Closed") =>
    (TotalTabs(state) = TotalTabs(previous) - 1 /\ HasClosed(state))

DedupNeverRemovesPinnedTabs ==
  (moved /\ event = "Dedup") =>
    (PinnedCount(state) = PinnedCount(previous) /\ TotalTabs(state) >= 1)
====
