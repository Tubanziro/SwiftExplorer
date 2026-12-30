import test from 'node:test';
import assert from 'node:assert/strict';

import { isAnyModalOpen, useExplorerStore } from '../src/store/explorerStore.ts';

const st = () => useExplorerStore.getState();
const activePane = () => {
  const g = st().getActiveGroup();
  return g.panes.find((p) => p.id === g.activePaneId);
};

function reset(respond = () => ({ ok: true, message: 'ok', affected: [], pairs: [] })) {
  const calls = [];
  globalThis.__TAURI_TEST_MOCK__ = {
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      return respond(cmd, args);
    },
  };
  st().hydrateSession(null, 'C:\\Work');
  useExplorerStore.setState({
    clipboard: null,
    undoStack: [],
    redoStack: [],
    operationLog: [],
    undoRedoBusy: false,
    undoRedoPhase: 'Idle',
    toasts: [],
    closedTabs: [],
    pendingCommand: null,
    conflictPrompt: null,
  });
  return calls;
}

test('a session with broken values still gives a usable workspace', () => {
  reset();
  st().hydrateSession(
    JSON.stringify({
      version: 3,
      layout: 'sideways',
      activeGroupId: 'gone',
      splitRatioH: 'wide',
      sidebarWidth: null,
      favorites: [null, { path: 5 }, { path: 'D:\\Ok' }],
      gestures: [{ pattern: 'XYZ', action: 'nav.back' }, { pattern: 'L', action: 'format.disk' }],
      customShortcuts: { newTab: 7, unknown: 'Ctrl+Q' },
      tabGroups: [
        null,
        {
          panes: [
            { tabs: [{ id: 't', path: 'D:\\A', history: ['D:\\A'], historyIndex: 99 }, { id: 't', path: 42 }], activeTabId: 'nope' },
            { tabs: 'none' },
          ],
          activePaneId: 'nope',
        },
      ],
    }),
    'C:\\Fallback',
  );

  const s = st();
  assert.ok(['1', '2h', '2v', '4'].includes(s.layout));
  assert.ok(Number.isFinite(s.splitRatioH) && Number.isFinite(s.sidebarWidth));
  assert.deepEqual(s.favorites.map((f) => f.path), ['D:\\Ok']);
  assert.ok(s.gestures.every((g) => /^[UDLR]*$/.test(g.pattern) && g.action !== 'format.disk'));
  assert.equal(s.customShortcuts.newTab, undefined);
  assert.ok(s.tabGroups.some((g) => g.id === s.activeGroupId));
  for (const g of s.tabGroups) {
    assert.equal(g.panes.length, 4);
    assert.ok(g.panes.some((p) => p.id === g.activePaneId));
    for (const p of g.panes) {
      assert.ok(p.tabs.some((t) => t.id === p.activeTabId));
      assert.equal(new Set(p.tabs.map((t) => t.id)).size, p.tabs.length);
      for (const t of p.tabs) assert.equal(t.history[t.historyIndex], t.path);
    }
  }
});

test('the duplicate count on the button matches what closing them removes', () => {
  reset();
  st().setLayout('2h');
  const [a, b] = st().getActiveGroup().panes;
  st().openTab(a.id, 'D:\\X', { activate: true });
  st().openTab(a.id, 'd:/x/', { activate: false });
  st().openTab(b.id, 'D:\\X', { activate: true });
  st().openTab(b.id, 'D:\\Y', { activate: true });

  const inPane = st().countDuplicateTabsInPane(a.id);
  const before = st().getActiveGroup().panes.slice(0, 2).flatMap((p) => p.tabs).length;
  const announced = st().countDuplicateTabsAll();
  assert.ok(announced > 0 && inPane >= 0);
  assert.equal(st().removeDuplicateTabsAll(), announced);
  const after = st().getActiveGroup().panes.slice(0, 2).flatMap((p) => p.tabs).length;
  assert.equal(before - after, announced);
  assert.equal(st().countDuplicateTabsAll(), 0);
});

test('a closed tab of a hidden pane reopens in a visible one', () => {
  reset();
  st().setLayout('4');
  const hiddenLater = st().getActiveGroup().panes[3];
  st().openTab(hiddenLater.id, 'D:\\Closed', { activate: true });
  const tab = st().getActiveGroup().panes[3].tabs.find((t) => t.path === 'D:\\Closed');
  st().closeTab(hiddenLater.id, tab.id);
  st().setLayout('1');

  st().reopenClosedTab(hiddenLater.id);
  assert.ok(activePane().tabs.some((t) => t.path === 'D:\\Closed'));
  assert.equal(st().getActiveGroup().panes[0].id, activePane().id);
});

test('pane commands run once and never wait for a hidden pane', () => {
  reset();
  st().setLayout('1');
  st().dispatchPaneCommand('newFolder', st().getActiveGroup().panes[2].id);
  assert.equal(st().pendingCommand, null);

  st().dispatchPaneCommand('newFolder');
  const { seq } = st().pendingCommand;
  st().consumePaneCommand(seq - 1);
  assert.equal(st().pendingCommand.seq, seq);
  st().consumePaneCommand(seq);
  assert.equal(st().pendingCommand, null);
});

test('redoing a copy leaves out the items that were skipped the first time', async () => {
  const pairs = [['C:\\a.txt', 'D:\\a.txt']];
  const calls = reset((cmd) => ({
    ok: true,
    message: '',
    affected: ['D:\\a.txt'],
    pairs: cmd === 'copy_or_move_items' ? pairs : [],
  }));
  st().recordOperation({
    kind: 'copy',
    label: 'copy',
    detail: 'D:\\',
    sources: ['C:\\a.txt', 'C:\\skipped.txt'],
    destDir: 'D:\\',
    paths: ['D:\\a.txt'],
    pairs,
  });
  await st().undoOperation();
  await st().redoOperation();
  const redo = calls.find((c) => c.cmd === 'copy_or_move_items');
  assert.deepEqual(redo.args.sources ?? redo.args.paths, ['C:\\a.txt']);
});

test('after a partial restore, redo only deletes what came back', async () => {
  const calls = reset((cmd) => ({
    ok: true,
    message: '',
    affected: cmd === 'restore_from_trash' ? ['C:\\b'] : ['C:\\b'],
    pairs: [],
  }));
  st().recordOperation({
    kind: 'delete_trash',
    label: 'delete',
    detail: 'C:\\',
    paths: ['C:\\a', 'C:\\b'],
  });
  await st().undoOperation();
  assert.deepEqual(st().redoStack[0].paths, ['C:\\b']);
  await st().redoOperation();
  assert.deepEqual(calls.find((c) => c.cmd === 'delete_items').args.paths, ['C:\\b']);
});

test('a transfer that overwrote something ends the redo history', async () => {
  reset((cmd) => {
    if (cmd === 'check_transfer_conflicts') return [];
    if (cmd === 'start_file_transfer') {
      return { ok: true, message: '', affected: ['D:\\a'], pairs: [], hadOverwrite: true };
    }
    return [];
  });
  useExplorerStore.setState({ redoStack: [{ id: 'r', kind: 'move', label: 'old', detail: '' }] });
  assert.equal(await st().executeTransfer(['C:\\a'], 'D:\\', false), true);
  assert.equal(st().redoStack.length, 0);
  assert.equal(st().undoStack.length, 0);
});

test('a transfer that stopped halfway can still be undone', async () => {
  const pairs = [['C:\\a', 'D:\\a'], ['C:\\b', 'D:\\b']];
  const calls = reset((cmd) => {
    if (cmd === 'check_transfer_conflicts') return [];
    if (cmd === 'start_file_transfer') {
      return { ok: false, message: 'キャンセルされました', affected: ['D:\\a', 'D:\\b'], pairs };
    }
    return { ok: true, message: '', affected: [], pairs: [] };
  });
  st().recordOperation({ kind: 'rename', label: 'older', detail: '', pairs: [['C:\\o', 'C:\\p']] });

  assert.equal(await st().executeTransfer(['C:\\a', 'C:\\b', 'C:\\c'], 'D:\\', true), false);
  assert.equal(st().toasts.at(-1).kind, 'error');
  await st().undoOperation();
  assert.deepEqual(calls.find((c) => c.cmd === 'move_exact_pairs').args.pairs, [
    ['D:\\b', 'C:\\b'],
    ['D:\\a', 'C:\\a'],
  ]);
  assert.equal(st().undoStack.at(-1).label, 'older');
});

test('a merge that stopped halfway ends the redo history', async () => {
  reset((cmd) =>
    cmd === 'start_file_transfer'
      ? { ok: false, message: 'x', affected: [], pairs: [], hadOverwrite: true }
      : [],
  );
  useExplorerStore.setState({ redoStack: [{ id: 'r', kind: 'move', label: 'old', detail: '' }] });
  assert.equal(await st().executeTransfer(['C:\\a'], 'D:\\', false), false);
  assert.equal(st().redoStack.length, 0);
});

test('nothing can be put into a ZIP, and the user is told why', async () => {
  const calls = reset();
  for (const [sources, isMove] of [[['C:\\a.txt'], true], [['C:\\x.zip::in.txt'], false]]) {
    assert.equal(await st().executeTransfer(sources, 'D:\\z.zip::in', isMove), false);
    assert.match(st().toasts.at(-1).text, /ZIP の中は変更できません/);
  }
  assert.deepEqual(calls, []);
});

test('a folder named *.zip is a normal destination', async () => {
  const calls = reset((cmd) =>
    cmd === 'check_transfer_conflicts' ? [] : { ok: true, message: '', affected: [], pairs: [] },
  );
  await st().executeTransfer(['C:\\a'], 'D:\\backup.zip', false);
  assert.ok(calls.some((c) => c.cmd === 'start_file_transfer'));
});

test('a slow copy out of a ZIP does not replace a newer clipboard', async () => {
  let release;
  reset((cmd) => {
    if (cmd === 'extract_zip_items_to_temp') {
      return new Promise((resolve) => {
        release = () => resolve(['C:\\Temp\\in.txt']);
      });
    }
    return null;
  });
  const slow = st().copyOrCutToClipboard(['C:\\x.zip::in.txt'], 'copy');
  await st().copyOrCutToClipboard(['C:\\new.txt'], 'cut');
  release();
  await slow;
  assert.deepEqual(st().clipboard, { mode: 'cut', paths: ['C:\\new.txt'] });
});

test('the clipboard state stays as it was if Windows refuses', async () => {
  reset((cmd) => {
    if (cmd === 'set_clipboard_files') throw new Error('busy');
    return null;
  });
  await st().copyOrCutToClipboard(['C:\\new.txt'], 'cut');
  assert.equal(st().clipboard, null);
  assert.equal(st().toasts.at(-1).kind, 'error');
});

test('isAnyModalOpen sees every dialog', () => {
  reset();
  assert.equal(isAnyModalOpen(st()), false);
  assert.equal(isAnyModalOpen({ ...st(), batchRenameEntries: [] }), false);
  for (const patch of [
    { settingsOpen: true },
    { commandPaletteOpen: true },
    { quickPreview: { entries: [], index: 0 } },
    { batchRenameEntries: [{}] },
    { conflictPrompt: {} },
    { zipViewerPath: 'C:\\a.zip' },
  ]) {
    assert.equal(isAnyModalOpen({ ...st(), ...patch }), true, JSON.stringify(patch));
  }
});

test('a closed tab comes back with its history and view, even after a restart', () => {
  reset();
  const pane = activePane();
  st().openTab(pane.id, 'D:\\A', { activate: true });
  st().navigateTab(pane.id, 'D:\\A\\B');
  st().setTabViewMode(pane.id, 'large');
  st().setTabFilter(pane.id, 'x');
  st().closeTab(pane.id, activePane().activeTabId);

  const saved = st().exportSessionJson();
  useExplorerStore.setState({ closedTabs: [] });
  st().hydrateSession(saved, 'C:\\Work');
  assert.deepEqual(st().closedTabs.map((r) => r.tab.path), ['D:\\A\\B']);

  st().reopenClosedTab();
  const tab = activePane().tabs.find((t) => t.id === activePane().activeTabId);
  assert.equal(tab.path, 'D:\\A\\B');
  assert.deepEqual(tab.history, ['D:\\A', 'D:\\A\\B']);
  assert.equal(tab.viewMode, 'large');
  assert.equal(tab.filterQuery, '');
  assert.equal(st().closedTabs.length, 0);
});

test('any of the closed tabs can be restored, and a folder is listed once', () => {
  reset();
  const pane = activePane();
  for (const path of ['D:\\A', 'D:\\B', 'd:\\a\\', 'D:\\C']) {
    st().openTab(pane.id, path, { activate: true });
    st().closeTab(pane.id, activePane().activeTabId);
  }
  assert.deepEqual(st().closedTabs.map((r) => r.tab.path), ['D:\\C', 'd:\\a\\', 'D:\\B']);

  st().reopenClosedTab(pane.id, st().closedTabs[2].tab.id);
  assert.ok(activePane().tabs.some((t) => t.path === 'D:\\B'));
  assert.deepEqual(st().closedTabs.map((r) => r.tab.path), ['D:\\C', 'd:\\a\\']);
});

test('the tabs of a deleted group can be restored', () => {
  reset();
  st().addTabGroup('Temp', 'D:\\InGroup');
  st().deleteTabGroup(st().activeGroupId);
  assert.ok(st().closedTabs.some((r) => r.tab.path === 'D:\\InGroup'));
});

test('broken closed tabs in the session file are dropped', () => {
  reset();
  const session = JSON.parse(st().exportSessionJson());
  session.closedTabs = [null, {}, { tab: { path: 3 } }, { paneId: 7, tab: { path: 'D:\\Ok' } }];
  st().hydrateSession(JSON.stringify(session), 'C:\\Work');
  assert.deepEqual(st().closedTabs.map((r) => r.tab.path), ['D:\\Ok']);
});

test('a double click opens a new tab and leaves the current one where it was', () => {
  reset();
  const pane = activePane();
  st().navigateTab(pane.id, 'D:\\A');
  st().navigateTab(pane.id, 'D:\\B');
  st().goBack(pane.id);
  const before = activePane().tabs[0];

  st().navigateTab(pane.id, 'D:\\New');
  st().moveNavigationToNewTab(pane.id, before, 'D:\\New');
  assert.deepEqual(activePane().tabs.map((t) => t.path), ['D:\\A', 'D:\\New']);
  assert.deepEqual(activePane().tabs[0], before);
  assert.equal(activePane().activeTabId, activePane().tabs[1].id);

  // A locked tab opened the folder in a new tab with the first click already
  const locked = activePane().tabs[0];
  st().setActiveTab(pane.id, locked.id);
  st().togglePinTab(pane.id, locked.id);
  const pinned = activePane().tabs.find((t) => t.id === locked.id);
  st().navigateTab(pane.id, 'D:\\Other');
  st().moveNavigationToNewTab(pane.id, pinned, 'D:\\Other');
  assert.equal(activePane().tabs.filter((t) => t.path === 'D:\\Other').length, 1);
});
