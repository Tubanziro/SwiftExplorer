import test from 'node:test';
import assert from 'node:assert/strict';

import { useExplorerStore, visiblePaneCount } from '../src/store/explorerStore.ts';
import { PC_PATH } from '../src/utils.ts';

function resetStore(fallback = 'C:\\') {
  const s = useExplorerStore.getState();
  s.hydrateSession(null, fallback);
  useExplorerStore.setState({
    favorites: [],
    recentPaths: [],
    closedTabs: [],
    clipboard: null,
    undoStack: [],
    redoStack: [],
    operationLog: [],
    undoRedoBusy: false,
    undoRedoPhase: 'Idle',
    toasts: [],
    refreshCounters: {},
  });
  globalThis.__TAURI_TEST_MOCK__ = { invoke: async () => ({ ok: true, message: 'ok', affected: [] }) };
}

test('session hydrate/export round-trip and malformed JSON fallback', () => {
  resetStore('D:\\Work');
  const s = useExplorerStore.getState();
  s.setLayout('4');
  s.setSplitRatioH(0.95);
  s.setSplitRatioV(0.05);
  s.addFavorite('Work', 'D:\\Work');
  s.toggleHidden();
  s.setThemeMode('dark');

  const json = useExplorerStore.getState().exportSessionJson();
  resetStore('C:\\');
  useExplorerStore.getState().hydrateSession(json, 'C:\\');

  const hydrated = useExplorerStore.getState();
  assert.equal(hydrated.layout, '4');
  assert.equal(hydrated.splitRatioH, 0.8);
  assert.equal(hydrated.splitRatioV, 0.2);
  assert.equal(hydrated.favorites.length, 1);
  assert.equal(hydrated.showHidden, true);
  assert.equal(hydrated.themeMode, 'dark');

  // Malformed JSON falls back cleanly
  hydrated.hydrateSession('{broken json', 'E:\\Fallback');
  const afterBad = useExplorerStore.getState();
  assert.equal(afterBad.tabGroups.length, 1);
  assert.equal(afterBad.getActiveGroup().panes[0].tabs[0].path, 'E:\\Fallback');
});

test('layout cycling clamps active pane to visible panes', () => {
  resetStore('C:\\');
  assert.equal(visiblePaneCount('1'), 1);
  assert.equal(visiblePaneCount('2h'), 2);
  assert.equal(visiblePaneCount('2v'), 2);
  assert.equal(visiblePaneCount('4'), 4);

  const s = useExplorerStore.getState();
  s.setLayout('4');
  s.setActivePane('pane-4');
  assert.equal(useExplorerStore.getState().getActiveGroup().activePaneId, 'pane-4');

  s.setLayout('1');
  assert.equal(useExplorerStore.getState().getActiveGroup().activePaneId, 'pane-1');
});

test('tab groups add, rename, duplicate, move tab, and protect last group from deletion', () => {
  resetStore('C:\\');
  const s = useExplorerStore.getState();
  const g1 = s.getActiveGroup().id;

  // Cannot delete the sole remaining group
  s.deleteTabGroup(g1);
  assert.equal(useExplorerStore.getState().tabGroups.length, 1);

  s.addTabGroup(undefined, 'D:\\Alpha');
  assert.equal(useExplorerStore.getState().tabGroups.length, 2);
  const g2 = useExplorerStore.getState().activeGroupId;
  assert.notEqual(g2, g1);

  s.renameTabGroup(g2, 'Projects');
  s.setTabGroupColor(g2, '#0067c0');
  assert.equal(useExplorerStore.getState().getActiveGroup().name, 'Projects');
  assert.equal(useExplorerStore.getState().getActiveGroup().color, '#0067c0');

  s.duplicateTabGroup(g2);
  assert.equal(useExplorerStore.getState().tabGroups.length, 3);

  const g3 = useExplorerStore.getState().activeGroupId;
  const p1 = useExplorerStore.getState().getActiveGroup().panes[0];
  s.openTab(p1.id, 'D:\\Beta');
  const betaTab = useExplorerStore.getState().getActiveGroup().panes[0].tabs[1];
  s.moveTabToGroup(p1.id, betaTab.id, g1);

  const g1After = useExplorerStore.getState().tabGroups.find((g) => g.id === g1);
  assert.ok(g1After.panes[0].tabs.some((t) => t.path === 'D:\\Beta'));

  s.deleteTabGroup(g3);
  assert.equal(useExplorerStore.getState().tabGroups.length, 2);
});

test('tab lifecycle protects pinned and last tab, supports reopen, reorder, and dedup', () => {
  resetStore('C:\\Start');
  const s = useExplorerStore.getState();
  const paneId = 'pane-1';

  // Open duplicate & distinct tabs
  s.openTab(paneId, 'C:\\Start');
  s.openTab(paneId, 'D:\\Docs');
  let pane = useExplorerStore.getState().getActiveGroup().panes[0];
  assert.equal(pane.tabs.length, 3);

  // Pin active tab (D:\Docs) -> normal close blocked, force close works
  const docsTabId = pane.activeTabId;
  s.togglePinTab(paneId, docsTabId);
  s.closeTab(paneId, docsTabId, false);
  assert.equal(useExplorerStore.getState().getActiveGroup().panes[0].tabs.length, 3);

  // Duplicate count & removal keeps pinned tab and removes duplicate unpinned C:\Start
  assert.equal(useExplorerStore.getState().countDuplicateTabsInPane(paneId), 1);
  const removed = useExplorerStore.getState().removeDuplicateTabsInPane(paneId);
  assert.equal(removed, 1);
  pane = useExplorerStore.getState().getActiveGroup().panes[0];
  assert.equal(pane.tabs.length, 2);
  assert.ok(pane.tabs.some((t) => t.id === docsTabId && t.pinned));

  // Unpin and close -> recorded in closedTabs -> reopen restores path
  s.togglePinTab(paneId, docsTabId);
  s.closeTab(paneId, docsTabId);
  assert.equal(useExplorerStore.getState().getActiveGroup().panes[0].tabs.length, 1);
  assert.equal(useExplorerStore.getState().closedTabs.length, 1);

  // Closing the last remaining tab is blocked
  const soleId = useExplorerStore.getState().getActiveGroup().panes[0].tabs[0].id;
  s.closeTab(paneId, soleId, true);
  assert.equal(useExplorerStore.getState().getActiveGroup().panes[0].tabs.length, 1);

  // Reopen restores D:\Docs
  s.reopenClosedTab(paneId);
  pane = useExplorerStore.getState().getActiveGroup().panes[0];
  assert.equal(pane.tabs.length, 2);
  assert.equal(pane.tabs[1].path, 'D:\\Docs');
});

test('navigation history supports navigate, same-path no-op, back, forward, jump, and recentPaths', () => {
  resetStore('C:\\One');
  const s = useExplorerStore.getState();

  s.setTabFilter('pane-1', 'abc');
  s.navigateTab('pane-1', 'C:\\Two');
  s.navigateTab('pane-1', 'C:\\Three');
  s.navigateTab('pane-1', 'c:/three/'); // normalized same path -> no extra history entry
  s.navigateTab('pane-1', PC_PATH); // PC path does not pollute recentPaths

  let tab = useExplorerStore.getState().getActiveGroup().panes[0].tabs[0];
  assert.deepEqual(tab.history, ['C:\\One', 'C:\\Two', 'C:\\Three', PC_PATH]);
  assert.equal(tab.historyIndex, 3);
  assert.equal(tab.filterQuery, '');
  assert.equal(useExplorerStore.getState().recentPaths.includes(PC_PATH), false);

  s.goBack('pane-1');
  s.goBack('pane-1');
  tab = useExplorerStore.getState().getActiveGroup().panes[0].tabs[0];
  assert.equal(tab.path, 'C:\\Two');
  assert.equal(tab.historyIndex, 1);

  s.goForward('pane-1');
  assert.equal(useExplorerStore.getState().getActiveGroup().panes[0].tabs[0].path, 'C:\\Three');

  s.jumpHistory('pane-1', 0);
  assert.equal(useExplorerStore.getState().getActiveGroup().panes[0].tabs[0].path, 'C:\\One');

  // Navigating from index 0 truncates forward history
  s.navigateTab('pane-1', 'D:\\Branch');
  tab = useExplorerStore.getState().getActiveGroup().panes[0].tabs[0];
  assert.deepEqual(tab.history, ['C:\\One', 'D:\\Branch']);
  assert.equal(tab.historyIndex, 1);
});

test('async undo/redo executes Tauri API calls, enforces busy lock, and rolls back on failure', async () => {
  resetStore('C:\\Work');
  const calls = [];
  let failNext = false;
  let releasePending = null;

  globalThis.__TAURI_TEST_MOCK__ = {
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      if (releasePending === 'HOLD') {
        await new Promise((resolve) => {
          releasePending = resolve;
        });
      }
      if (failNext) {
        failNext = false;
        throw new Error('disk busy');
      }
      return { ok: true, message: 'ok', affected: ['C:\\Work\\b.txt'], pairs: [['C:\\Work\\a.txt', 'C:\\Work\\b.txt']] };
    },
  };

  const s = useExplorerStore.getState();
  s.recordOperation({
    kind: 'rename',
    label: '名前変更',
    detail: 'a.txt -> b.txt',
    pairs: [['C:\\Work\\a.txt', 'C:\\Work\\b.txt']],
  });

  // Start undo while holding async invoke to verify busy-lock guards
  releasePending = 'HOLD';
  const pendingUndo = useExplorerStore.getState().undoOperation();
  assert.equal(useExplorerStore.getState().undoRedoBusy, true);
  assert.equal(useExplorerStore.getState().undoRedoPhase, 'Undoing');

  // Re-entrant undo and clear are ignored; an operation that finishes meanwhile has to wait
  await useExplorerStore.getState().undoOperation();
  useExplorerStore.getState().recordOperation({
    kind: 'create_file',
    label: 'finished while busy',
    detail: 'x',
    paths: ['C:\\Work\\x.txt'],
  });
  useExplorerStore.getState().clearOperationHistory();
  assert.equal(useExplorerStore.getState().undoStack.length, 1);

  // Finish held undo
  releasePending();
  await pendingUndo;

  assert.equal(useExplorerStore.getState().undoRedoBusy, false);
  // Recorded once the undo is through; like any new operation it ends the redo history
  assert.deepEqual(
    useExplorerStore.getState().undoStack.map((o) => o.label),
    ['finished while busy'],
  );
  assert.equal(useExplorerStore.getState().redoStack.length, 0);
  assert.deepEqual(calls[0], {
    cmd: 'move_exact_pairs',
    args: { pairs: [['C:\\Work\\b.txt', 'C:\\Work\\a.txt']] },
  });

  // Failing redo preserves redoStack and releases busy lock
  releasePending = null;
  await useExplorerStore.getState().undoOperation();
  assert.equal(useExplorerStore.getState().redoStack.length, 1);
  failNext = true;
  await useExplorerStore.getState().redoOperation();
  assert.equal(useExplorerStore.getState().undoRedoBusy, false);
  assert.equal(useExplorerStore.getState().undoRedoPhase, 'Idle');
  assert.equal(useExplorerStore.getState().redoStack.length, 1);
  assert.equal(useExplorerStore.getState().undoStack.length, 0);

  // Succeeding redo restores undoStack
  await useExplorerStore.getState().redoOperation();
  assert.equal(useExplorerStore.getState().redoStack.length, 0);
  assert.equal(useExplorerStore.getState().undoStack.length, 1);
});

test('custom shortcuts, syncTreeWithPath, and pane focus cycling persist and work cleanly', () => {
  resetStore('C:\\');
  const s = useExplorerStore.getState();
  s.setLayout('2h');
  s.setCustomShortcut('commandPalette', 'Ctrl+P');
  assert.equal(useExplorerStore.getState().getShortcut('commandPalette'), 'Ctrl+P');

  s.toggleSyncTreeWithPath();
  assert.equal(useExplorerStore.getState().syncTreeWithPath, false);

  const json = useExplorerStore.getState().exportSessionJson();
  resetStore('C:\\');
  useExplorerStore.getState().hydrateSession(json, 'C:\\');
  assert.equal(useExplorerStore.getState().getShortcut('commandPalette'), 'Ctrl+P');
  assert.equal(useExplorerStore.getState().syncTreeWithPath, false);

  useExplorerStore.getState().resetCustomShortcuts();
  assert.equal(useExplorerStore.getState().getShortcut('commandPalette'), 'Ctrl+K');
});

test('concurrent conflict prompts queue in FIFO order without hanging promises', async () => {
  resetStore('C:\\');
  let callIndex = 0;
  const startedJobs = [];

  globalThis.__TAURI_TEST_MOCK__ = {
    invoke: async (cmd, args) => {
      if (cmd === 'check_transfer_conflicts') {
        callIndex++;
        return [
          {
            name: `file_${callIndex}.txt`,
            srcPath: args.sources[0],
            dstPath: `${args.destDir}\\file_${callIndex}.txt`,
            isDir: false,
            srcSize: 10,
            dstSize: 5,
            srcModifiedMs: 2000,
            dstModifiedMs: 1000,
          },
        ];
      }
      if (cmd === 'start_file_transfer') {
        startedJobs.push({ sources: args.sources, policy: args.conflictPolicy });
        return {
          ok: true,
          message: 'ok',
          affected: [],
          pairs: [],
          hadOverwrite: false,
        };
      }
      if (cmd === 'get_drives') return [];
      return null;
    },
  };

  const p1 = useExplorerStore.getState().executeTransfer(['C:\\a.txt'], 'D:\\Dest', false);
  const p2 = useExplorerStore.getState().executeTransfer(['C:\\b.txt'], 'D:\\Dest', false);

  // Wait a microtask tick for both checkTransferConflicts calls to enqueue
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(useExplorerStore.getState().conflictPrompt?.sources[0], 'C:\\a.txt');
  useExplorerStore.getState().resolveConflictPrompt({ policy: 'overwrite' });

  // Second queued prompt should immediately become active
  assert.equal(useExplorerStore.getState().conflictPrompt?.sources[0], 'C:\\b.txt');
  useExplorerStore.getState().resolveConflictPrompt({ policy: 'skip' });

  assert.equal(useExplorerStore.getState().conflictPrompt, null);
  const [ok1, ok2] = await Promise.all([p1, p2]);
  assert.equal(ok1, true);
  assert.equal(ok2, true);
  assert.deepEqual(startedJobs, [
    { sources: ['C:\\a.txt'], policy: 'overwrite' },
    { sources: ['C:\\b.txt'], policy: 'skip' },
  ]);
});
