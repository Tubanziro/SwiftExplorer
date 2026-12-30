import type { FileEntry } from "../types";

export type EntryFilterPredicate = (entry: FileEntry) => boolean;

export function parseSizeToken(raw: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(gb|mb|kb|g|m|k|b)?$/i.exec(raw.trim());
  if (!m) return null;
  const num = Number(m[1]);
  const unit = (m[2] ?? "b").toLowerCase();
  const mult =
    unit === "gb" || unit === "g"
      ? 1024 ** 3
      : unit === "mb" || unit === "m"
      ? 1024 ** 2
      : unit === "kb" || unit === "k"
      ? 1024
      : 1;
  return num * mult;
}

export function parseDateToken(raw: string, nowMs = Date.now()): number | null {
  const mRel = /^(\d+)(d|h|w)$/i.exec(raw.trim());
  if (mRel) {
    const n = Number(mRel[1]);
    const unit = mRel[2].toLowerCase();
    const mult =
      unit === "w" ? 7 * 86_400_000 : unit === "d" ? 86_400_000 : 3_600_000;
    return nowMs - n * mult;
  }
  const parsed = Date.parse(raw.trim());
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Matches `*` and `?` in time proportional to pattern × name. A regular expression would backtrack
 * for ages on patterns such as `*a*a*a*a*b`, freezing the window while the user is typing.
 */
export function matchesWildcard(name: string, pattern: string): boolean {
  let n = 0;
  let p = 0;
  let starP = -1;
  let starN = 0;
  while (n < name.length) {
    if (pattern[p] === "*") {
      starP = p++;
      starN = n;
    } else if (p < pattern.length && (pattern[p] === "?" || pattern[p] === name[n])) {
      n++;
      p++;
    } else if (starP >= 0) {
      p = starP + 1;
      n = ++starN;
    } else {
      return false;
    }
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

/**
 * Compiles a filter query once into a fast predicate function so large directories
 * never re-split strings, re-parse numbers/dates, or re-compile RegExps per entry.
 */
export function compileEntryFilter(
  rawQuery: string,
  nowMs = Date.now()
): EntryFilterPredicate | null {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return null;
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const checks: EntryFilterPredicate[] = [];
  for (const tok of tokens) {
    if (tok.startsWith("ext:")) {
      const ext = tok.slice(4).replace(/^\./, "");
      // Still being typed: do not hide everything meanwhile
      if (!ext) continue;
      checks.push((e) => !e.isDir && e.extension.toLowerCase() === ext);
    } else if (tok === "type:dir" || tok === "type:folder") {
      checks.push((e) => e.isDir);
    } else if (tok === "type:file") {
      checks.push((e) => !e.isDir);
    } else if (tok.startsWith("size:>")) {
      const min = parseSizeToken(tok.slice(6));
      if (min !== null) {
        checks.push((e) => !e.isDir && e.size >= min);
      }
    } else if (tok.startsWith("size:<")) {
      const max = parseSizeToken(tok.slice(6));
      if (max !== null) {
        checks.push((e) => !e.isDir && e.size <= max);
      }
    } else if (tok.startsWith("modified:>") || tok.startsWith("date:>")) {
      const ts = parseDateToken(tok.slice(tok.indexOf(">") + 1), nowMs);
      if (ts !== null) {
        checks.push((e) => e.modifiedMs >= ts);
      }
    } else if (tok.startsWith("modified:<") || tok.startsWith("date:<")) {
      const ts = parseDateToken(tok.slice(tok.indexOf("<") + 1), nowMs);
      if (ts !== null) {
        checks.push((e) => e.modifiedMs <= ts);
      }
    } else if (tok.includes("*") || tok.includes("?")) {
      checks.push((e) => matchesWildcard(e.name.toLowerCase(), tok));
    } else {
      checks.push((e) => e.name.toLowerCase().includes(tok));
    }
  }

  if (checks.length === 0) return null;
  if (checks.length === 1) return checks[0];
  return (entry: FileEntry) => {
    for (let i = 0; i < checks.length; i++) {
      if (!checks[i](entry)) return false;
    }
    return true;
  };
}
