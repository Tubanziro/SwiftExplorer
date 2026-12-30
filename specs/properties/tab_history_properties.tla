\* Hand-written safety and reachability properties for tab_history.
---- MODULE tab_history_properties ----
EXTENDS tab_history, Naturals

LenOf(s) ==
  IF s = "L1_I0" THEN 1
  ELSE IF s \in {"L2_I0", "L2_I1"} THEN 2
  ELSE 3

IndexOf(s) ==
  IF s \in {"L1_I0", "L2_I0", "L3_I0"} THEN 0
  ELSE IF s \in {"L2_I1", "L3_I1"} THEN 1
  ELSE 2

\* Reachability checks (each MUST be violated by TLC)
neverAtMaxLen == LenOf(state) /= 3
neverMovesBack == ~(moved /\ outcome = "MovedBack")
neverMovesForward == ~(moved /\ outcome = "MovedForward")
neverJumps == ~(moved /\ outcome = "Jumped")
neverTruncatesForward == ~(moved /\ event = "NavigateNew" /\ IndexOf(previous) < LenOf(previous) - 1)

\* Safety invariants (each MUST hold across all reachable states)
IndexAlwaysInBounds ==
  IndexOf(state) >= 0 /\ IndexOf(state) < LenOf(state)

NavigateNewEndsAtTip ==
  (moved /\ event = "NavigateNew") =>
    (outcome = "Navigated" /\ IndexOf(state) = LenOf(state) - 1)

NavigateSameNeverChanges ==
  (moved /\ event = "NavigateSame") =>
    (state = previous /\ outcome = "Same")

BackAtZeroIsNoop ==
  (moved /\ event = "Back" /\ IndexOf(previous) = 0) =>
    (state = previous /\ outcome = "Same")

ForwardAtTipIsNoop ==
  (moved /\ event = "Forward" /\ IndexOf(previous) = LenOf(previous) - 1) =>
    (state = previous /\ outcome = "Same")

BackDecrementsIndexByOne ==
  (moved /\ outcome = "MovedBack") =>
    (IndexOf(state) = IndexOf(previous) - 1 /\ LenOf(state) = LenOf(previous))

ForwardIncrementsIndexByOne ==
  (moved /\ outcome = "MovedForward") =>
    (IndexOf(state) = IndexOf(previous) + 1 /\ LenOf(state) = LenOf(previous))

OutOfBoundsJumpIsNoop ==
  (moved /\ event = "JumpOutOfBounds") =>
    (state = previous /\ outcome = "Same")
====
