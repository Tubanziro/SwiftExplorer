import test from 'node:test';
import assert from 'node:assert/strict';

import { compileEntryFilter, matchesWildcard } from '../src/utils/entryFilter.ts';
import { buildBatchRenameRows } from '../src/utils/batchRename.ts';
import { cursorAt, pathsBetween, resolveCursor } from '../src/utils/listCursor.ts';
import { createSessionSaver } from '../src/utils/sessionSaver.ts';
import { getGridColumns, getTileRowHeight, pathsInRect } from '../src/components/pane/gridMetrics.ts';

const entry = (path, extra = {}) => {
  const name = path.slice(path.lastIndexOf('\\') + 1);
  const dot = name.lastIndexOf('.');
  return { path, name, isDir: false, size: 1, modifiedMs: 0, extension: dot > 0 ? name.slice(dot + 1) : '', ...extra };
};

test('wildcards match whole names and never backtrack for long', () => {
  assert.equal(matchesWildcard('photo.png', '*.png'), true);
  assert.equal(matchesWildcard('photo.png.bak', '*.png'), false);
  assert.equal(matchesWildcard('a.b', 'a?b'), true);
  assert.equal(matchesWildcard('aXb', 'a.b'), false);
  assert.equal(matchesWildcard('', '*'), true);
  assert.equal(matchesWildcard('', '?'), false);
  const started = performance.now();
  assert.equal(matchesWildcard('a'.repeat(250), '*a'.repeat(30) + 'b'), false);
  assert.ok(performance.now() - started < 200);
});

test('an unfinished ext: token does not hide everything', () => {
  assert.equal(compileEntryFilter('ext:')?.(entry('C:\\a.txt')) ?? true, true);
  assert.equal(compileEntryFilter('ext:PNG')(entry('C:\\a.PnG')), true);
  assert.equal(compileEntryFilter('ext:.png')(entry('C:\\a.jpg')), false);
});

const opts = {
  findText: '',
  replaceText: '',
  useRegex: false,
  template: '{name}',
  startNum: 1,
  caseMode: 'keep',
  extOverride: '',
};
const names = (rows) => rows.map((r) => r.newName);

test('batch rename inserts names literally', () => {
  assert.deepEqual(names(buildBatchRenameRows([entry('C:\\{n}$&.txt')], { ...opts, template: '{name}_{nn}' })), [
    '{n}$&_01.txt',
  ]);
  assert.deepEqual(
    names(buildBatchRenameRows([entry('C:\\ab.txt')], { ...opts, findText: '(a)(b)', replaceText: '$2$1', useRegex: true })),
    ['ba.txt'],
  );
});

test('batch rename reports collisions per folder and broken patterns', () => {
  const same = { ...opts, template: 'x' };
  const across = buildBatchRenameRows([entry('C:\\1\\a.txt'), entry('C:\\2\\b.txt')], same);
  assert.deepEqual(across.map((r) => r.error), [null, null]);
  const within = buildBatchRenameRows([entry('C:\\1\\a.txt'), entry('C:\\1\\b.txt')], same);
  assert.ok(within.every((r) => r.error));
  assert.ok(buildBatchRenameRows([entry('C:\\a')], { ...opts, findText: '(', useRegex: true })[0].error);
  assert.ok(buildBatchRenameRows([entry('C:\\a.txt')], { ...opts, template: 'con' })[0].error);
});

test('list cursors follow their item through sorting and removal', () => {
  const list = ['a', 'b', 'c'].map((path) => ({ path }));
  const onB = cursorAt(list, 1);
  assert.equal(resolveCursor([...list].reverse(), onB), 1);
  assert.equal(resolveCursor([list[1], list[0]], onB), 0);
  assert.equal(resolveCursor([list[0]], onB), 0);
  assert.equal(resolveCursor([], onB), -1);
  assert.equal(resolveCursor(list, null), -1);
  assert.equal(cursorAt(list, 9), null);
  assert.deepEqual(pathsBetween(list, 2, 1), ['b', 'c']);
});

test('the selection rectangle finds rows that are not rendered', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ kind: 'detail', entry: { path: `f${i}` }, index: i }));
  const spans = rows.map((_, i) => ({ start: i * 24, end: (i + 1) * 24 }));
  const rect = (top, bottom, left = 20, right = 60) => ({ top, bottom, left, right });
  assert.equal(pathsInRect(rows, spans, rect(12, 999 * 24 + 1), 'details', 500).length, 1000);
  assert.deepEqual(pathsInRect(rows, spans, rect(25, 47), 'details', 500), ['f1']);
  assert.deepEqual(pathsInRect(rows, spans, rect(25, 47, 600, 700), 'details', 500), []);
});

test('the selection rectangle picks single tiles and skips group headers', () => {
  const h = getTileRowHeight('medium', false);
  const rows = [
    { kind: 'group' },
    { kind: 'grid', entries: ['a', 'b', 'c'].map((path, index) => ({ entry: { path }, index })) },
  ];
  const spans = [{ start: 0, end: 30 }, { start: 30, end: 30 + h }];
  const hit = (left, right) => pathsInRect(rows, spans, { left, right, top: 0, bottom: 60 }, 'medium', 0);
  assert.deepEqual(hit(15, 20), ['a']);
  assert.deepEqual(hit(15, 130), ['a', 'b']);
  assert.deepEqual(hit(900, 950), []);
  assert.ok(getTileRowHeight('medium', true) > h);
});

test('as many columns as fit, and at least one', () => {
  assert.equal(getGridColumns(0, 'large'), 1);
  // 2 × 10 padding, 104 per tile, 5 between them
  assert.equal(getGridColumns(20 + 3 * 104 + 2 * 5, 'medium'), 3);
  assert.equal(getGridColumns(20 + 3 * 104 + 2 * 5 - 1, 'medium'), 2);
});

test('the session saver writes a pending change on flush and keeps the order', async () => {
  const log = [];
  let state = 'old';
  const saver = createSessionSaver(async () => {
    const current = state;
    await new Promise((r) => setTimeout(r, current === 'old' ? 15 : 1));
    log.push(current);
    if (current === 'old') throw new Error('disk full');
  }, 60_000);

  await saver.flush();
  assert.deepEqual(log, []);
  saver.schedule();
  const first = saver.flush();
  await new Promise((r) => setImmediate(r)); // the first save is running now
  state = 'new';
  saver.schedule();
  await Promise.all([first, saver.flush()]);
  assert.deepEqual(log, ['old', 'new']);
});
