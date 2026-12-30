\* Hand-written safety and reachability properties for mouse_gesture.
---- MODULE mouse_gesture_properties ----
EXTENDS mouse_gesture

EngagedStates == {"EngagedEmpty", "EngagedPattern"}

\* Reachability checks (each MUST be violated by TLC)
neverTracks == state /= "Tracking"
neverEngages == state \notin EngagedStates
neverExecutes == ~(moved /\ outcome = "ExecuteAndSuppress")
neverPreventsContextMenu == ~(moved /\ outcome = "PreventContextMenu")
neverAbortsEngaged == ~(moved /\ previous \in EngagedStates /\ event = "MoveLostButton" /\ outcome = "HideOverlay")

\* Safety invariants (each MUST hold across all reachable states)
BlockedRightDownNeverTracks ==
  (moved /\ event = "RightDownBlocked") => (state = previous /\ outcome = "None")

ClickWithoutDragNeverSuppressesOrExecutes ==
  (moved /\ previous = "Tracking" /\ event \in {"RightUpMatched", "RightUpUnmatched"}) =>
    (state = "Idle" /\ outcome = "None")

ExecuteOnlyOnEngagedPatternWithMatch ==
  (moved /\ outcome = "ExecuteAndSuppress") =>
    (previous = "EngagedPattern" /\ event = "RightUpMatched" /\ state = "SuppressMenu")

PreventContextMenuOnlyWhenSuppressing ==
  (moved /\ outcome = "PreventContextMenu") =>
    (previous = "SuppressMenu" /\ event = "ContextMenu" /\ state = "Idle")

LostButtonAlwaysReturnsToIdle ==
  (moved /\ event = "MoveLostButton" /\ previous \in ({"Tracking"} \cup EngagedStates)) =>
    state = "Idle"

ShowOverlayOnlyWhenEnteringEngaged ==
  (moved /\ outcome = "ShowOverlay") =>
    (previous = "Tracking" /\ state \in EngagedStates)
====
