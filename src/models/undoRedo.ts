export type UndoRedoBusy = "Idle" | "Undoing" | "Redoing";

export interface UndoRedoState<T> {
  busy: UndoRedoBusy;
  undoStack: readonly T[];
  redoStack: readonly T[];
  maxDepth: number;
}

export function createUndoRedoState<T>(maxDepth = 50): UndoRedoState<T> {
  return {
    busy: "Idle",
    undoStack: [],
    redoStack: [],
    maxDepth: Math.max(1, maxDepth),
  };
}

export type UndoRedoEvent<T> =
  | { type: "Record"; op: T }
  | { type: "StartUndo" }
  | { type: "StartRedo" }
  | { type: "FinishOk"; updatedOp?: T }
  | { type: "FinishErr" }
  | { type: "Clear" };

export type UndoRedoEffect<T> =
  | { type: "RunUndo"; op: T }
  | { type: "RunRedo"; op: T }
  | { type: "NothingToUndo" }
  | { type: "NothingToRedo" }
  | { type: "CommittedUndo"; op: T }
  | { type: "CommittedRedo"; op: T };

export function stepUndoRedo<T>(
  state: UndoRedoState<T>,
  event: UndoRedoEvent<T>
): { state: UndoRedoState<T>; effects: UndoRedoEffect<T>[] } {
  const cap = Math.max(1, state.maxDepth);

  switch (event.type) {
    case "Record": {
      if (state.busy !== "Idle") {
        return { state, effects: [] };
      }
      const nextUndo = [...state.undoStack.slice(-(cap - 1)), event.op];
      return {
        state: {
          ...state,
          undoStack: nextUndo,
          redoStack: [],
        },
        effects: [],
      };
    }

    case "StartUndo": {
      if (state.busy !== "Idle") {
        return { state, effects: [] };
      }
      if (state.undoStack.length === 0) {
        return { state, effects: [{ type: "NothingToUndo" }] };
      }
      const top = state.undoStack[state.undoStack.length - 1];
      return {
        state: { ...state, busy: "Undoing" },
        effects: [{ type: "RunUndo", op: top }],
      };
    }

    case "StartRedo": {
      if (state.busy !== "Idle") {
        return { state, effects: [] };
      }
      if (state.redoStack.length === 0) {
        return { state, effects: [{ type: "NothingToRedo" }] };
      }
      const top = state.redoStack[state.redoStack.length - 1];
      return {
        state: { ...state, busy: "Redoing" },
        effects: [{ type: "RunRedo", op: top }],
      };
    }

    case "FinishOk": {
      if (state.busy === "Undoing" && state.undoStack.length > 0) {
        const top = state.undoStack[state.undoStack.length - 1];
        const committed = event.updatedOp ?? top;
        return {
          state: {
            ...state,
            busy: "Idle",
            undoStack: state.undoStack.slice(0, -1),
            redoStack: [...state.redoStack.slice(-(cap - 1)), committed],
          },
          effects: [{ type: "CommittedUndo", op: committed }],
        };
      }
      if (state.busy === "Redoing" && state.redoStack.length > 0) {
        const top = state.redoStack[state.redoStack.length - 1];
        const committed = event.updatedOp ?? top;
        return {
          state: {
            ...state,
            busy: "Idle",
            redoStack: state.redoStack.slice(0, -1),
            undoStack: [...state.undoStack.slice(-(cap - 1)), committed],
          },
          effects: [{ type: "CommittedRedo", op: committed }],
        };
      }
      return { state, effects: [] };
    }

    case "FinishErr": {
      if (state.busy === "Idle") {
        return { state, effects: [] };
      }
      return {
        state: { ...state, busy: "Idle" },
        effects: [],
      };
    }

    case "Clear": {
      if (state.busy !== "Idle") {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          undoStack: [],
          redoStack: [],
        },
        effects: [],
      };
    }
  }
}
