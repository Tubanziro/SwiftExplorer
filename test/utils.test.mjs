import test from 'node:test';
import assert from 'node:assert/strict';

import {
  cleanWinPath,
  formatBytes,
  formatKeyboardEventToCombo,
  getDateGroupBucket,
  getParentDir,
  getTabTitle,
  getVolumeRoot,
  isDownloadsPath,
  isImageExt,
  isMarkdownExt,
  isPcPath,
  isPdfExt,
  isSameOrInside,
  isThumbnailMediaExt,
  isVideoExt,
  matchesShortcutCombo,
  matchShortcutWithReverse,
  nextRequestId,
  normalizePathKey,
  patternToArrows,
  PC_PATH,
  planDrop,
  splitBreadcrumbs,
  toNavigablePaths,
  uid,
} from '../src/utils.ts';

test('normalizePathKey handles PC path, drive roots, slashes, and case', () => {
  assert.equal(isPcPath('::PC'), true);
  assert.equal(isPcPath(' ::pc '), true);
  assert.equal(normalizePathKey('::PC'), '::pc');
  assert.equal(normalizePathKey('C:'), 'c:\\');
  assert.equal(normalizePathKey('C:\\'), 'c:\\');
  assert.equal(normalizePathKey('d:/Programs/SwiftExplorer///'), 'd:\\programs\\swiftexplorer');
});

test('getTabTitle formats PC, drive roots, and folder names', () => {
  assert.equal(getTabTitle(PC_PATH), 'PC');
  assert.equal(getTabTitle('c:\\'), 'ローカル ディスク (C:)');
  assert.equal(getTabTitle('D:'), 'ローカル ディスク (D:)');
  assert.equal(getTabTitle('D:\\Programs\\SwiftExplorer\\'), 'SwiftExplorer');
});

test('splitBreadcrumbs produces navigable segments', () => {
  assert.deepEqual(splitBreadcrumbs(PC_PATH), [{ label: 'PC', path: PC_PATH }]);
  assert.deepEqual(splitBreadcrumbs(''), []);
  assert.deepEqual(splitBreadcrumbs('D:\\Programs\\SwiftExplorer'), [
    { label: 'D:', path: 'D:\\' },
    { label: 'Programs', path: 'D:\\Programs' },
    { label: 'SwiftExplorer', path: 'D:\\Programs\\SwiftExplorer' },
  ]);
});

test('getParentDir walks up to drive root and then to PC view', () => {
  assert.equal(getParentDir(PC_PATH), null);
  assert.equal(getParentDir('C:\\'), PC_PATH);
  assert.equal(getParentDir('C:'), PC_PATH);
  assert.equal(getParentDir('D:\\Programs'), 'D:\\');
  assert.equal(getParentDir('D:\\Programs\\SwiftExplorer\\'), 'D:\\Programs');
});

test('isDownloadsPath detects explicit downloadsPath and standard folder names', () => {
  assert.equal(isDownloadsPath(PC_PATH), false);
  assert.equal(isDownloadsPath('C:\\Users\\Alice\\Downloads'), true);
  assert.equal(isDownloadsPath('C:\\Users\\Alice\\ダウンロード'), true);
  assert.equal(isDownloadsPath('D:\\CustomDL', 'd:/customdl/'), true);
  assert.equal(isDownloadsPath('D:\\Work', 'C:\\Users\\Alice\\Downloads'), false);
});

test('getDateGroupBucket classifies timestamps across all 7 Windows Explorer buckets', () => {
  // Wednesday, 2026-06-17 15:00 local time
  const now = new Date(2026, 5, 17, 15, 0, 0);
  const ts = (y, m, d, h = 12) => new Date(y, m, d, h, 0, 0).getTime();

  assert.equal(getDateGroupBucket(ts(2026, 5, 17, 9), now).id, 'today');
  assert.equal(getDateGroupBucket(ts(2026, 5, 16, 18), now).id, 'yesterday');
  assert.equal(getDateGroupBucket(ts(2026, 5, 14, 12), now).id, 'this_week');
  assert.equal(getDateGroupBucket(ts(2026, 5, 2, 12), now).id, 'this_month');
  assert.equal(getDateGroupBucket(ts(2026, 4, 10, 12), now).id, 'last_month');
  assert.equal(getDateGroupBucket(ts(2026, 1, 15, 12), now).id, 'this_year');
  assert.equal(getDateGroupBucket(ts(2025, 11, 31, 23), now).id, 'older');
});

test('formatBytes formats zero, small files, KB, MB, and GB', () => {
  assert.equal(formatBytes(0), '0 KB');
  assert.equal(formatBytes(1), '1 KB');
  assert.equal(formatBytes(1023), '1 KB');
  assert.equal(formatBytes(2048), '2 KB');
  assert.equal(formatBytes(1024 * 1024), '1.00 MB');
  assert.equal(formatBytes(15 * 1024 * 1024), '15.0 MB');
  assert.equal(formatBytes(200 * 1024 * 1024), '200 MB');
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2.00 GB');
});

test('UNC network paths preserve leading double-backslash across helpers', () => {
  assert.equal(normalizePathKey('\\\\NAS\\Share\\Docs\\'), '\\\\nas\\share\\docs');
  assert.equal(normalizePathKey('//NAS/Share/'), '\\\\nas\\share');
  assert.equal(getTabTitle('\\\\NAS\\Share'), '\\\\NAS\\Share');
  assert.equal(getTabTitle('\\\\NAS\\Share\\Docs'), 'Docs');
  assert.deepEqual(splitBreadcrumbs('\\\\NAS\\Share\\Docs\\Sub'), [
    { label: '\\\\NAS\\Share', path: '\\\\NAS\\Share' },
    { label: 'Docs', path: '\\\\NAS\\Share\\Docs' },
    { label: 'Sub', path: '\\\\NAS\\Share\\Docs\\Sub' },
  ]);
  assert.equal(getParentDir('\\\\NAS\\Share\\Docs'), '\\\\NAS\\Share');
  assert.equal(getParentDir('\\\\NAS\\Share'), PC_PATH);
});

test('gesture arrow formatting, media extension predicates, and uid uniqueness', () => {
  assert.equal(patternToArrows('LRUD'), '← → ↑ ↓');
  assert.equal(isImageExt('PNG'), true);
  assert.equal(isImageExt('txt'), false);
  assert.equal(isVideoExt('MKV'), true);
  assert.equal(isVideoExt('png'), false);
  assert.equal(isPdfExt('PDF'), true);
  assert.equal(isMarkdownExt('md'), true);
  assert.equal(isThumbnailMediaExt('webp'), true);
  assert.equal(isThumbnailMediaExt('mp4'), true);
  assert.equal(isThumbnailMediaExt('rs'), false);
  assert.notEqual(uid('t'), uid('t'));
});

test('shortcut combo formatter and matcher handle modifiers and Space', () => {
  assert.equal(
    formatKeyboardEventToCombo({ ctrlKey: true, altKey: false, shiftKey: true, key: 't' }),
    'Ctrl+Shift+T'
  );
  assert.equal(
    formatKeyboardEventToCombo({ ctrlKey: false, altKey: false, shiftKey: false, key: ' ' }),
    'Space'
  );
  assert.equal(
    matchesShortcutCombo({ ctrlKey: true, altKey: false, shiftKey: false, key: 'k' }, 'Ctrl+K'),
    true
  );
  assert.equal(
    matchesShortcutCombo({ ctrlKey: false, altKey: false, shiftKey: false, key: 'F6' }, 'F6'),
    true
  );
});

test('every spelling of a path is cleaned to the same one', () => {
  assert.equal(cleanWinPath('\\\\?\\C:\\a//b'), 'C:\\a\\b');
  assert.equal(cleanWinPath('\\\\?\\UNC\\srv\\share\\x'), '\\\\srv\\share\\x');
  assert.equal(cleanWinPath('//srv//share'), '\\\\srv\\share');
  assert.equal(normalizePathKey('\\\\?\\C:\\Work\\'), normalizePathKey('c:/work'));
});

test('UNC paths have a volume, crumbs and a parent', () => {
  assert.equal(getVolumeRoot('\\\\Srv\\Share\\a\\b'), '\\\\srv\\share');
  assert.equal(getVolumeRoot('\\\\srv'), '');
  assert.equal(getVolumeRoot('\\\\?\\D:\\x'), 'd:');
  assert.equal(getVolumeRoot('::PC'), '');
  const crumbs = splitBreadcrumbs('\\\\srv\\share\\a');
  assert.equal(crumbs.at(-1).path, '\\\\srv\\share\\a');
  assert.ok(crumbs.every((c) => c.path === PC_PATH || c.path.startsWith('\\\\srv')));
});

test('only folders and ZIP files can become tabs or bookmarks', () => {
  assert.deepEqual(toNavigablePaths(['C:\\dir', 'C:\\a.txt', 'C:\\b.ZIP'], ['c:\\DIR']), [
    'C:\\dir',
    'C:\\b.ZIP::',
  ]);
  assert.deepEqual(toNavigablePaths(['C:\\folder.zip'], ['C:\\folder.zip']), ['C:\\folder.zip']);
});

test('drops never go into the dragged item itself', () => {
  assert.equal(isSameOrInside('C:\\ab', 'C:\\a'), false);
  assert.equal(isSameOrInside('c:\\A\\b', 'C:\\a'), true);
  assert.equal(isSameOrInside('C:\\x', 'C:\\'), true);
  assert.equal(planDrop(['C:\\a'], 'C:\\a\\sub', true).blocked, true);
  assert.equal(planDrop(['C:\\a.zip'], 'C:\\a.zip::', false).blocked, true);
  // Moving to where an item already is does nothing; copying makes a duplicate
  assert.deepEqual(planDrop(['C:\\d\\1', 'C:\\e\\2'], 'C:\\d', true).items, ['C:\\e\\2']);
  assert.deepEqual(planDrop(['C:\\d\\1'], 'C:\\d', false).items, ['C:\\d\\1']);
});

test('Shift reverses a shortcut and request ids only grow', () => {
  const key = (shiftKey) => ({ key: 'F6', ctrlKey: false, altKey: false, shiftKey });
  assert.equal(matchShortcutWithReverse(key(false), 'F6'), 'forward');
  assert.equal(matchShortcutWithReverse(key(true), 'F6'), 'reverse');
  assert.equal(matchShortcutWithReverse(key(true), 'Shift+F6'), 'forward');
  assert.equal(matchShortcutWithReverse(key(false), 'F7'), null);
  const ids = [nextRequestId(), nextRequestId(), nextRequestId()];
  assert.ok(ids[0] < ids[1] && ids[1] < ids[2]);
});
