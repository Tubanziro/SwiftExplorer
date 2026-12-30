import test from 'node:test';
import assert from 'node:assert/strict';

import {
  exploreStateSpace,
  formatViolation,
  unreachableGoal,
} from '../src/models/explore.ts';
import {
  computeGestureDirection,
  ENGAGE_DISTANCE,
  INITIAL_MOUSE_GESTURE_STATE,
  stepMouseGesture,
} from '../src/models/mouseGesture.ts';
import {
  createUndoRedoState,
  stepUndoRedo,
} from '../src/models/undoRedo.ts';
import {
  createTabHistory,
  stepTabHistory,
} from '../src/models/tabHistory.ts';
import { stepPaneTabs } from '../src/models/paneTabs.ts';

test('mouseGesture: exhaustive BFS verifies all safety invariants and return-to-Idle liveness', () => {
  const dirs = ['L', 'R'];
  const events = (st) => {
    const out = [
      { type: 'RightDown', enabled: true },
      { type: 'RightDown', enabled: false },
      { type: 'Move', buttonHeld: true, distFromStart: ENGAGE_DISTANCE - 1, segmentDir: null },
      { type: 'Move', buttonHeld: true, distFromStart: ENGAGE_DISTANCE, segmentDir: null },
      { type: 'Move', buttonHeld: false, distFromStart: ENGAGE_DISTANCE, segmentDir: null },
      { type: 'RightUp', matchedAction: 'nav.back' },
      { type: 'RightUp', matchedAction: null },
      { type: 'ContextMenu' },
      { type: 'SuppressTimeout' },
    ];
    if (st.pattern.length < 2) {
      for (const d of dirs) {
        out.push({ type: 'Move', buttonHeld: true, distFromStart: ENGAGE_DISTANCE + 10, segmentDir: d });
      }
    }
    return out;
  };

  const res = exploreStateSpace({
    inits: [INITIAL_MOUSE_GESTURE_STATE],
    keyOf: (s) => `${s.phase}|${s.pattern}`,
    events,
    step: stepMouseGesture,
    invariants: [
      {
        name: 'pattern_only_present_when_engaged',
        holds: (s) => s.phase === 'Engaged' || s.pattern === '',
      },
      {
        name: 'pattern_has_no_consecutive_duplicate_directions',
        holds: (s) => {
          for (let i = 1; i < s.pattern.length; i++) {
            if (s.pattern[i] === s.pattern[i - 1]) return false;
          }
          return true;
        },
      },
    ],
    transitionInvariants: [
      {
        name: 'blocked_right_down_never_mutates',
        holds: (prev, ev, next, fx) =>
          ev.type !== 'RightDown' || ev.enabled || (next === prev && fx.length === 0),
      },
      {
        name: 'right_click_without_drag_never_suppresses_or_executes',
        holds: (prev, ev, next, fx) =>
          !(prev.phase === 'Tracking' && ev.type === 'RightUp') ||
          (next.phase === 'Idle' && fx.length === 0),
      },
      {
        name: 'execute_action_only_on_engaged_non_empty_matched_right_up',
        holds: (prev, ev, next, fx) => {
          const hasExec = fx.some((e) => e.type === 'ExecuteAction');
          if (!hasExec) return true;
          return (
            prev.phase === 'Engaged' &&
            prev.pattern.length > 0 &&
            ev.type === 'RightUp' &&
            ev.matchedAction !== null &&
            next.phase === 'SuppressMenu'
          );
        },
      },
      {
        name: 'prevent_context_menu_only_from_suppress_menu',
        holds: (prev, ev, next, fx) => {
          const prevents = fx.some((e) => e.type === 'PreventContextMenu');
          if (!prevents) return true;
          return (
            prev.phase === 'SuppressMenu' &&
            ev.type === 'ContextMenu' &&
            next.phase === 'Idle'
          );
        },
      },
      {
        name: 'losing_right_button_while_engaged_hides_overlay_and_returns_idle',
        holds: (prev, ev, next, fx) => {
          if (prev.phase === 'Engaged' && ev.type === 'Move' && !ev.buttonHeld) {
            return next.phase === 'Idle' && fx.some((e) => e.type === 'HideOverlay');
          }
          return true;
        },
      },
    ],
  });

  assert.equal(res.ok, true, res.ok ? '' : formatViolation(res.violation));
  assert.ok(res.graph.states.size >= 8);

  const stuck = unreachableGoal(
    res.graph,
    (s) => s.phase !== 'Idle',
    (s) => s.phase === 'Idle',
    () => true
  );
  assert.equal(stuck.length, 0, 'Every non-Idle gesture state must be able to return to Idle');

  assert.equal(computeGestureDirection(10, 0, 26), null);
  assert.equal(computeGestureDirection(30, 5, 26), 'R');
  assert.equal(computeGestureDirection(-30, 5, 26), 'L');
  assert.equal(computeGestureDirection(5, 30, 26), 'D');
  assert.equal(computeGestureDirection(5, -30, 26), 'U');
});

test('undoRedo: exhaustive BFS verifies mutual exclusion, stack integrity, and error recovery', () => {
  const events = () => [
    { type: 'Record', op: 'op' },
    { type: 'StartUndo' },
    { type: 'StartRedo' },
    { type: 'FinishOk' },
    { type: 'FinishErr' },
    { type: 'Clear' },
  ];

  const res = exploreStateSpace({
    inits: [createUndoRedoState(3)],
    keyOf: (s) => `${s.busy}|${s.undoStack.length}|${s.redoStack.length}`,
    events,
    step: stepUndoRedo,
    invariants: [
      {
        name: 'undoing_requires_non_empty_undo_stack',
        holds: (s) => s.busy !== 'Undoing' || s.undoStack.length > 0,
      },
      {
        name: 'redoing_requires_non_empty_redo_stack',
        holds: (s) => s.busy !== 'Redoing' || s.redoStack.length > 0,
      },
      {
        name: 'stacks_never_exceed_max_depth',
        holds: (s) =>
          s.undoStack.length <= s.maxDepth && s.redoStack.length <= s.maxDepth,
      },
    ],
    transitionInvariants: [
      {
        name: 'busy_blocks_record_start_and_clear',
        holds: (prev, ev, next, fx) => {
          if (
            prev.busy !== 'Idle' &&
            (ev.type === 'Record' ||
              ev.type === 'StartUndo' ||
              ev.type === 'StartRedo' ||
              ev.type === 'Clear')
          ) {
            return next === prev && fx.length === 0;
          }
          return true;
        },
      },
      {
        name: 'record_when_idle_clears_redo_stack',
        holds: (prev, ev, next) =>
          !(prev.busy === 'Idle' && ev.type === 'Record') ||
          next.redoStack.length === 0,
      },
      {
        name: 'finish_err_returns_idle_without_dropping_stacks',
        holds: (prev, ev, next) => {
          if (prev.busy !== 'Idle' && ev.type === 'FinishErr') {
            return (
              next.busy === 'Idle' &&
              next.undoStack.length === prev.undoStack.length &&
              next.redoStack.length === prev.redoStack.length
            );
          }
          return true;
        },
      },
      {
        name: 'committed_undo_moves_one_item_from_undo_to_redo',
        holds: (prev, _ev, next, fx) => {
          if (!fx.some((e) => e.type === 'CommittedUndo')) return true;
          return (
            prev.busy === 'Undoing' &&
            next.busy === 'Idle' &&
            next.undoStack.length === prev.undoStack.length - 1 &&
            next.redoStack.length === Math.min(prev.maxDepth, prev.redoStack.length + 1)
          );
        },
      },
      {
        name: 'committed_redo_moves_one_item_from_redo_to_undo',
        holds: (prev, _ev, next, fx) => {
          if (!fx.some((e) => e.type === 'CommittedRedo')) return true;
          return (
            prev.busy === 'Redoing' &&
            next.busy === 'Idle' &&
            next.redoStack.length === prev.redoStack.length - 1 &&
            next.undoStack.length === Math.min(prev.maxDepth, prev.undoStack.length + 1)
          );
        },
      },
    ],
  });

  assert.equal(res.ok, true, res.ok ? '' : formatViolation(res.violation));
  assert.ok(res.graph.states.size >= 20);

  const stuckBusy = unreachableGoal(
    res.graph,
    (s) => s.busy !== 'Idle',
    (s) => s.busy === 'Idle',
    (e) => e.type === 'FinishErr'
  );
  assert.equal(stuckBusy.length, 0, 'Every busy state must recover to Idle on FinishErr');
});

test('tabHistory: exhaustive BFS verifies bounds, truncation, and idempotency', () => {
  const norm = (p) => p.toLowerCase();
  const paths = ['C:\\A', 'C:\\B', 'C:\\C', 'C:\\D'];

  const res = exploreStateSpace({
    inits: [createTabHistory('C:\\A', 3)],
    keyOf: (s) => `${s.history.join('|')}#${s.index}`,
    events: (s) => [
      ...paths.map((p) => ({ type: 'Navigate', path: p })),
      { type: 'Back' },
      { type: 'Forward' },
      { type: 'Jump', index: -1 },
      { type: 'Jump', index: 0 },
      { type: 'Jump', index: s.history.length - 1 },
      { type: 'Jump', index: s.history.length },
    ],
    step: (s, e) => {
      const r = stepTabHistory(s, e, norm);
      return { state: r.state, effects: r.outcome };
    },
    invariants: [
      {
        name: 'non_empty_and_bounded_length',
        holds: (s) => s.history.length >= 1 && s.history.length <= s.maxLen,
      },
      {
        name: 'index_always_within_history_bounds',
        holds: (s) => s.index >= 0 && s.index < s.history.length,
      },
    ],
    transitionInvariants: [
      {
        name: 'navigate_to_same_path_is_noop',
        holds: (prev, ev, next, outcome) => {
          if (ev.type === 'Navigate' && norm(ev.path) === norm(prev.history[prev.index])) {
            return next === prev && outcome === 'Same';
          }
          return true;
        },
      },
      {
        name: 'navigate_to_new_path_truncates_forward_and_ends_at_tip',
        holds: (prev, ev, next, outcome) => {
          if (ev.type === 'Navigate' && norm(ev.path) !== norm(prev.history[prev.index])) {
            return (
              outcome === 'Navigated' &&
              next.index === next.history.length - 1 &&
              next.history[next.index] === ev.path
            );
          }
          return true;
        },
      },
      {
        name: 'back_and_forward_step_by_exactly_one',
        holds: (prev, _ev, next, outcome) => {
          if (outcome === 'MovedBack') {
            return next.index === prev.index - 1 && next.history.length === prev.history.length;
          }
          if (outcome === 'MovedForward') {
            return next.index === prev.index + 1 && next.history.length === prev.history.length;
          }
          return true;
        },
      },
    ],
  });

  assert.equal(res.ok, true, res.ok ? '' : formatViolation(res.violation));
  assert.ok(res.graph.states.size >= 15);
});

test('paneTabs: exhaustive BFS verifies never-empty, active validity, pinned protection, and dedup', () => {
  const norm = (p) => p.toLowerCase();
  const makeInitial = () => ({
    tabs: [{ id: 't0', path: 'C:\\A', pinned: false }],
    activeTabId: 't0',
    closedPaths: [],
    maxClosed: 2,
  });

  const canonicalize = (st) => {
    const renamed = st.tabs.map((t, i) => ({ ...t, id: `t${i}` }));
    const activeIdx = Math.max(0, st.tabs.findIndex((t) => t.id === st.activeTabId));
    return {
      tabs: renamed,
      activeTabId: renamed[activeIdx].id,
      closedPaths: st.closedPaths,
      maxClosed: st.maxClosed,
    };
  };

  const res = exploreStateSpace({
    inits: [makeInitial()],
    keyOf: (s) =>
      `${s.tabs.map((t) => `${t.path}:${t.pinned ? 'P' : 'U'}`).join(',')}|${s.activeTabId}|${s.closedPaths.join(',')}`,
    events: (s) => {
      const evs = [
        { type: 'Close', tabId: s.activeTabId, forcePinned: false },
        { type: 'Close', tabId: s.activeTabId, forcePinned: true },
        { type: 'TogglePin', tabId: s.activeTabId },
        { type: 'SwitchRelative', delta: 1 },
        { type: 'Dedup', normalizeKey: norm },
      ];
      if (s.tabs.length < 3) {
        evs.push({
          type: 'Open',
          tab: { id: 'new_a', path: 'C:\\A', pinned: false },
          activate: true,
        });
        evs.push({
          type: 'Open',
          tab: { id: 'new_b', path: 'C:\\B', pinned: false },
          activate: false,
        });
        evs.push({
          type: 'ReopenClosed',
          createTab: (path) => ({ id: 'reopen', path, pinned: false }),
        });
      }
      return evs;
    },
    step: (s, e) => {
      const r = stepPaneTabs(s, e);
      return { state: canonicalize(r.state), effects: r.outcome };
    },
    invariants: [
      {
        name: 'pane_always_has_at_least_one_tab',
        holds: (s) => s.tabs.length >= 1,
      },
      {
        name: 'active_tab_id_always_exists_in_tabs',
        holds: (s) => s.tabs.some((t) => t.id === s.activeTabId),
      },
    ],
    transitionInvariants: [
      {
        name: 'normal_close_never_closes_pinned_tab',
        holds: (prev, ev, next, outcome) => {
          if (ev.type === 'Close' && !ev.forcePinned) {
            const target = prev.tabs.find((t) => t.id === ev.tabId);
            if (target?.pinned) {
              return outcome === 'BlockedPinned' && next.tabs.length === prev.tabs.length;
            }
          }
          return true;
        },
      },
      {
        name: 'last_tab_is_never_closed',
        holds: (prev, ev, next, outcome) => {
          if (ev.type === 'Close' && prev.tabs.length === 1) {
            return (
              (outcome === 'BlockedLast' || outcome === 'BlockedPinned') &&
              next.tabs.length === 1
            );
          }
          return true;
        },
      },
      {
        name: 'dedup_preserves_all_pinned_tabs_and_leaves_no_duplicate_unpinned_paths',
        holds: (prev, ev, next) => {
          if (ev.type !== 'Dedup') return true;
          const prevPinned = prev.tabs.filter((t) => t.pinned).length;
          const nextPinned = next.tabs.filter((t) => t.pinned).length;
          if (nextPinned !== prevPinned) return false;
          const seen = new Set(next.tabs.filter((t) => t.pinned).map((t) => norm(t.path)));
          for (const t of next.tabs) {
            if (t.pinned) continue;
            const k = norm(t.path);
            if (seen.has(k)) return false;
            seen.add(k);
          }
          return true;
        },
      },
    ],
  });

  assert.equal(res.ok, true, res.ok ? '' : formatViolation(res.violation));
  assert.ok(res.graph.states.size >= 40);
});
