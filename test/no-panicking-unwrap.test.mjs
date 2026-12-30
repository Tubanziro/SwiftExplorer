import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT, 'src-tauri/src');

const blank = (text) => text.replace(/[^\n]/g, ' ');

function maskLiterals(s) {
  let out = '';
  let i = 0;
  const isIdent = (c) => /[A-Za-z0-9_]/.test(c || ' ');
  while (i < s.length) {
    const c = s[i];
    const raw = isIdent(s[i - 1]) ? null : /^b?r(#*)"/.exec(s.slice(i, i + 40));
    if (raw) {
      const close = `"${raw[1]}`;
      const end = s.indexOf(close, i + raw[0].length) + close.length;
      out += blank(s.slice(i, end));
      i = end;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
      out += blank(s.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    if (c === "'" && s[i + 1] === '\\') {
      const end = s.indexOf("'", i + 3) + 1;
      out += blank(s.slice(i, end));
      i = end;
      continue;
    }
    if (c === "'" && s[i + 2] === "'") {
      out += '   ';
      i += 3;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function withoutTestCode(text) {
  let s = maskLiterals(text.replace(/\r\n/g, '\n'));
  const attr = /#\[cfg\((?:test|all\(test\b[^\]]*\))\)\]/g;
  for (let m = attr.exec(s); m; m = attr.exec(s)) {
    const brace = s.indexOf('{', m.index);
    const semi = s.indexOf(';', m.index);
    let end;
    if (semi >= 0 && (brace < 0 || semi < brace)) end = semi + 1;
    else {
      let depth = 0;
      end = brace;
      do {
        if (s[end] === '{') depth += 1;
        else if (s[end] === '}') depth -= 1;
        end += 1;
      } while (depth > 0 && end < s.length);
    }
    s = s.slice(0, m.index) + blank(s.slice(m.index, end)) + s.slice(end);
    attr.lastIndex = end;
  }
  return s;
}

function panickingCalls(text) {
  const s = withoutTestCode(text);
  const found = [];
  for (const m of s.matchAll(/\.(unwrap|expect)\s*\(/g)) {
    const lineNo = s.slice(0, m.index).split('\n').length;
    const rawLine = text.replace(/\r\n/g, '\n').split('\n')[lineNo - 1] ?? '';
    if (rawLine.includes('error while running SwiftExplorer')) continue;
    found.push(lineNo);
  }
  return found;
}

function walkRust(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkRust(full));
    else if (entry.name.endsWith('.rs') && entry.name !== 'gen_tla.rs') out.push(full);
  }
  return out;
}

test('本番 Rust コードは unwrap / expect でパニックしない（release は panic=abort）', () => {
  const found = walkRust(SRC_DIR).flatMap((file) =>
    panickingCalls(fs.readFileSync(file, 'utf8')).map(
      (line) => `${path.relative(ROOT, file)}:${line}`
    )
  );
  assert.deepEqual(found, []);
});
