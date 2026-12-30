import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { SPECS } from '../scripts/verify-tla.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('自動生成された Rust の .tla は現在の状態機械と完全に一致している', () => {
  const res = spawnSync(
    'cargo',
    [
      'run',
      '--quiet',
      '--manifest-path',
      path.join(ROOT, 'src-tauri/Cargo.toml'),
      '--bin',
      'gen_tla',
      '--',
      '--check',
    ],
    { cwd: ROOT, encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test('自動生成された TypeScript の .tla は現在の状態機械と完全に一致している', () => {
  const res = spawnSync(
    'node',
    [path.join(ROOT, 'scripts/gen-ts-tla.mjs'), '--check'],
    { cwd: ROOT, encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test('全6つの状態機械コアに自動生成 .tla と手書き性質 .tla が分離して存在する', () => {
  assert.equal(SPECS.length, 6);
  for (const spec of SPECS) {
    const genPath = path.join(ROOT, 'specs/generated', `${spec.name}.tla`);
    const propPath = path.join(ROOT, 'specs/properties', `${spec.name}_properties.tla`);
    assert.ok(fs.existsSync(genPath), `${genPath} がない`);
    assert.ok(fs.existsSync(propPath), `${propPath} がない`);

    const gen = fs.readFileSync(genPath, 'utf8');
    const prop = fs.readFileSync(propPath, 'utf8');

    assert.match(gen, new RegExp(`---- MODULE ${spec.name} ----`));
    assert.match(gen, /Move\(s, e\) ==/);
    assert.match(gen, /Spec == Init \/\\ \[\]\[Next\]_vars/);

    assert.match(prop, new RegExp(`---- MODULE ${spec.name}_properties ----`));
    assert.match(prop, new RegExp(`EXTENDS ${spec.name}\\b`));

    for (const inv of spec.safety) {
      if (inv === 'TypeOK') continue;
      assert.match(
        prop,
        new RegExp(`^${inv}\\s*==`, 'm'),
        `${spec.name}_properties.tla に安全性質 ${inv} が定義されていない`
      );
    }
    for (const reach of spec.reach) {
      assert.match(
        prop,
        new RegExp(`^${reach}\\s*==`, 'm'),
        `${spec.name}_properties.tla に到達性チェック ${reach} が定義されていない`
      );
    }
  }
});
