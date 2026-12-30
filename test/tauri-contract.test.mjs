import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walkRust(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkRust(full));
    else if (entry.name.endsWith('.rs')) out.push(full);
  }
  return out;
}

test('src/api.ts の全 invoke コマンドが Rust の generate_handler! と一致する', () => {
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.ts'), 'utf8');
  const libSrc = fs.readFileSync(path.join(ROOT, 'src-tauri/src/lib.rs'), 'utf8');

  const invoked = new Set(
    [...apiSrc.matchAll(/invoke\(\s*"([a-z0-9_]+)"/g)].map((m) => m[1])
  );
  assert.ok(invoked.size >= 20);

  const handlerBlock = /generate_handler!\[([\s\S]*?)\]/.exec(libSrc);
  assert.ok(handlerBlock, 'generate_handler! が見つからない');
  const registered = new Set(
    [...handlerBlock[1].matchAll(/\b([a-z][a-z0-9_]*)\b/g)].map((m) => m[1])
  );

  const missingInRust = [...invoked].filter((c) => !registered.has(c));
  const unusedInTs = [...registered].filter((c) => !invoked.has(c));
  assert.deepEqual(missingInRust, [], `Rust 側に未登録のコマンド: ${missingInRust.join(', ')}`);
  assert.deepEqual(unusedInTs, [], `TS 側から呼ばれていないコマンド: ${unusedInTs.join(', ')}`);
});

test('src/api.ts が listen する全イベントが Rust 側から emit されている', () => {
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.ts'), 'utf8');
  const rustSources = walkRust(path.join(ROOT, 'src-tauri/src'))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');

  const listened = [...apiSrc.matchAll(/listen(?:<[^>]+>)?\(\s*"([a-z0-9-]+)"/g)].map(
    (m) => m[1]
  );
  assert.ok(listened.length >= 2);
  for (const ev of listened) {
    assert.ok(
      rustSources.includes(`.emit("${ev}"`) || rustSources.includes(`.emit(\n`),
      `Rust 側にイベント "${ev}" の emit が見つからない`
    );
    assert.match(
      rustSources,
      new RegExp(`\\.emit\\(\\s*"${ev}"`),
      `Rust 側に .emit("${ev}", ...) がない`
    );
  }
});
