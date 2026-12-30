import test from "node:test";
import assert from "node:assert/strict";
import {
  compileEntryFilter,
  parseDateToken,
  parseSizeToken,
} from "../src/utils/entryFilter.ts";

const NOW = Date.UTC(2026, 11, 31, 0, 0, 0);

const makeEntry = (overrides) => ({
  name: "sample.txt",
  path: "C:\\Work\\sample.txt",
  isDir: false,
  isHidden: false,
  isSystem: false,
  isSymlink: false,
  isCloudOnly: false,
  size: 2048,
  modifiedMs: NOW - 2 * 86_400_000,
  createdMs: NOW - 10 * 86_400_000,
  extension: "txt",
  ...overrides,
});

test("parseSizeToken and parseDateToken handle units and relative dates", () => {
  assert.equal(parseSizeToken("10kb"), 10 * 1024);
  assert.equal(parseSizeToken("2.5mb"), 2.5 * 1024 * 1024);
  assert.equal(parseSizeToken("1g"), 1024 ** 3);
  assert.equal(parseSizeToken("nope"), null);

  assert.equal(parseDateToken("7d", NOW), NOW - 7 * 86_400_000);
  assert.equal(parseDateToken("2h", NOW), NOW - 2 * 3_600_000);
  assert.equal(parseDateToken("1w", NOW), NOW - 7 * 86_400_000);
  assert.equal(parseDateToken("not-a-date", NOW), null);
});

test("compileEntryFilter supports ext, type, size, modified, wildcard, and combined AND queries", () => {
  const entries = [
    makeEntry({ name: "photo_01.png", extension: "png", size: 5 * 1024 * 1024, modifiedMs: NOW - 86_400_000 }),
    makeEntry({ name: "notes.txt", extension: "txt", size: 500, modifiedMs: NOW - 20 * 86_400_000 }),
    makeEntry({ name: "src", isDir: true, extension: "", size: 0, modifiedMs: NOW - 3_600_000 }),
  ];

  const byExt = compileEntryFilter("ext:.png", NOW);
  assert.deepEqual(entries.filter(byExt).map((e) => e.name), ["photo_01.png"]);

  const byDir = compileEntryFilter("type:dir", NOW);
  assert.deepEqual(entries.filter(byDir).map((e) => e.name), ["src"]);

  const bySizeAndDate = compileEntryFilter("size:>1mb modified:>7d", NOW);
  assert.deepEqual(entries.filter(bySizeAndDate).map((e) => e.name), ["photo_01.png"]);

  const byWildcard = compileEntryFilter("photo_??.png", NOW);
  assert.deepEqual(entries.filter(byWildcard).map((e) => e.name), ["photo_01.png"]);

  assert.equal(compileEntryFilter("   ", NOW), null);
});
