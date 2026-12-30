export type GesturePhase = "Idle" | "Tracking" | "Engaged" | "SuppressMenu";
export type GestureDir = "L" | "R" | "U" | "D";

export const ENGAGE_DISTANCE = 14;

export interface MouseGestureState {
  phase: GesturePhase;
  pattern: string;
}

export const INITIAL_MOUSE_GESTURE_STATE: MouseGestureState = {
  phase: "Idle",
  pattern: "",
};

export type MouseGestureEvent =
  | { type: "RightDown"; enabled: boolean }
  | {
      type: "Move";
      buttonHeld: boolean;
      distFromStart: number;
      segmentDir: GestureDir | null;
    }
  | { type: "RightUp"; matchedAction: string | null }
  | { type: "ContextMenu" }
  | { type: "SuppressTimeout" };

export type MouseGestureEffect =
  | { type: "ShowOverlay" }
  | { type: "HideOverlay" }
  | { type: "ScheduleSuppressClear" }
  | { type: "PreventContextMenu" }
  | { type: "ExecuteAction"; action: string };

export function computeGestureDirection(
  dx: number,
  dy: number,
  threshold: number
): GestureDir | null {
  if (Math.hypot(dx, dy) < threshold) return null;
  if (Math.abs(dx) > Math.abs(dy)) {
    return dx > 0 ? "R" : "L";
  }
  return dy > 0 ? "D" : "U";
}

export function stepMouseGesture(
  state: MouseGestureState,
  event: MouseGestureEvent
): { state: MouseGestureState; effects: MouseGestureEffect[] } {
  switch (event.type) {
    case "RightDown": {
      if (!event.enabled) {
        return { state, effects: [] };
      }
      if (state.phase === "Idle" || state.phase === "SuppressMenu") {
        return {
          state: { phase: "Tracking", pattern: "" },
          effects: [],
        };
      }
      return { state, effects: [] };
    }

    case "Move": {
      if (state.phase === "Tracking") {
        if (!event.buttonHeld) {
          return {
            state: INITIAL_MOUSE_GESTURE_STATE,
            effects: [],
          };
        }
        if (event.distFromStart >= ENGAGE_DISTANCE) {
          const nextPattern = event.segmentDir ?? "";
          return {
            state: { phase: "Engaged", pattern: nextPattern },
            effects: [{ type: "ShowOverlay" }],
          };
        }
        return { state, effects: [] };
      }

      if (state.phase === "Engaged") {
        if (!event.buttonHeld) {
          return {
            state: INITIAL_MOUSE_GESTURE_STATE,
            effects: [{ type: "HideOverlay" }],
          };
        }
        if (
          event.segmentDir &&
          state.pattern[state.pattern.length - 1] !== event.segmentDir
        ) {
          return {
            state: {
              phase: "Engaged",
              pattern: state.pattern + event.segmentDir,
            },
            effects: [],
          };
        }
        return { state, effects: [] };
      }

      return { state, effects: [] };
    }

    case "RightUp": {
      if (state.phase === "Tracking") {
        return {
          state: INITIAL_MOUSE_GESTURE_STATE,
          effects: [],
        };
      }
      if (state.phase === "Engaged") {
        const effects: MouseGestureEffect[] = [
          { type: "HideOverlay" },
          { type: "ScheduleSuppressClear" },
        ];
        if (state.pattern.length > 0 && event.matchedAction) {
          effects.push({ type: "ExecuteAction", action: event.matchedAction });
        }
        return {
          state: { phase: "SuppressMenu", pattern: "" },
          effects,
        };
      }
      return { state, effects: [] };
    }

    case "ContextMenu": {
      if (state.phase === "SuppressMenu") {
        return {
          state: INITIAL_MOUSE_GESTURE_STATE,
          effects: [{ type: "PreventContextMenu" }],
        };
      }
      return { state, effects: [] };
    }

    case "SuppressTimeout": {
      if (state.phase === "SuppressMenu") {
        return {
          state: INITIAL_MOUSE_GESTURE_STATE,
          effects: [],
        };
      }
      return { state, effects: [] };
    }
  }
}
