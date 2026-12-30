export interface TabHistoryState {
  history: readonly string[];
  index: number;
  maxLen: number;
}

export type TabHistoryEvent =
  | { type: "Navigate"; path: string }
  | { type: "Back" }
  | { type: "Forward" }
  | { type: "Jump"; index: number };

export type TabHistoryOutcome =
  | "Same"
  | "Navigated"
  | "MovedBack"
  | "MovedForward"
  | "Jumped";

export function createTabHistory(
  initialPath: string,
  maxLen = 50
): TabHistoryState {
  return {
    history: [initialPath],
    index: 0,
    maxLen: Math.max(1, maxLen),
  };
}

export function stepTabHistory(
  state: TabHistoryState,
  event: TabHistoryEvent,
  normalizeKey: (path: string) => string
): { state: TabHistoryState; outcome: TabHistoryOutcome; changed: boolean } {
  const maxLen = Math.max(1, state.maxLen);
  const current = state.history[state.index] ?? state.history[0] ?? "";

  switch (event.type) {
    case "Navigate": {
      const clean = event.path.trim();
      if (!clean || normalizeKey(clean) === normalizeKey(current)) {
        return { state, outcome: "Same", changed: false };
      }
      const nextHistory = [
        ...state.history.slice(0, state.index + 1),
        clean,
      ].slice(-maxLen);
      return {
        state: {
          history: nextHistory,
          index: nextHistory.length - 1,
          maxLen,
        },
        outcome: "Navigated",
        changed: true,
      };
    }

    case "Back": {
      if (state.index <= 0) {
        return { state, outcome: "Same", changed: false };
      }
      return {
        state: {
          ...state,
          index: state.index - 1,
        },
        outcome: "MovedBack",
        changed: true,
      };
    }

    case "Forward": {
      if (state.index >= state.history.length - 1) {
        return { state, outcome: "Same", changed: false };
      }
      return {
        state: {
          ...state,
          index: state.index + 1,
        },
        outcome: "MovedForward",
        changed: true,
      };
    }

    case "Jump": {
      if (
        event.index < 0 ||
        event.index >= state.history.length ||
        event.index === state.index
      ) {
        return { state, outcome: "Same", changed: false };
      }
      return {
        state: {
          ...state,
          index: event.index,
        },
        outcome: "Jumped",
        changed: true,
      };
    }
  }
}
