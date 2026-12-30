import type { FileEntry } from "../types";
import { getParentDir, normalizePathKey } from "../utils";

export type CaseMode = "keep" | "lower" | "upper" | "title";

export interface BatchRenameOptions {
  findText: string;
  replaceText: string;
  useRegex: boolean;
  template: string;
  startNum: number;
  caseMode: CaseMode;
  extOverride: string;
}

export interface BatchRenameRow {
  entry: FileEntry;
  oldName: string;
  newName: string;
  changed: boolean;
  error: string | null;
}

const WIN_RESERVED_NAME = /^(CON|PRN|AUX|NUL|(COM|LPT)[1-9\u00b9\u00b2\u00b3])$/;

function validateBatchFilename(newName: string): string | null {
  if (!newName.trim()) return "名前が空です";
  if (newName === "." || newName === "..") return "「.」や「..」は使用できません";
  if (/[<>:"/\\|?*\x00-\x1f]/.test(newName)) return "使用できない文字が含まれています";
  if (/[. ]$/.test(newName)) return "末尾にピリオドやスペースは使用できません";
  const stem = newName.split(".")[0].trimEnd().toUpperCase();
  if (WIN_RESERVED_NAME.test(stem)) return `「${stem}」は Windows の予約名です`;
  return null;
}

function splitNameAndExt(name: string, isDir: boolean): { base: string; ext: string } {
  if (isDir) return { base: name, ext: "" };
  const idx = name.lastIndexOf(".");
  if (idx <= 0) return { base: name, ext: "" };
  return { base: name.slice(0, idx), ext: name.slice(idx + 1) };
}

function applyCase(s: string, mode: CaseMode): string {
  if (mode === "lower") return s.toLowerCase();
  if (mode === "upper") return s.toUpperCase();
  if (mode === "title") return s.replace(/\b\w/g, (c) => c.toUpperCase());
  return s;
}

/**
 * Fills in all placeholders in one pass, so file names that happen to contain `{n}` or `$&` are
 * inserted literally instead of being expanded themselves.
 */
function expandTemplate(template: string, base: string, num: number, ext: string): string {
  return template.replace(/\{(name|nnn|nn|n|ext)\}/g, (_match, key: string) => {
    switch (key) {
      case "name":
        return base;
      case "ext":
        return ext;
      default:
        return String(num).padStart(key.length, "0");
    }
  });
}

export function buildBatchRenameRows(
  entries: readonly FileEntry[],
  opts: BatchRenameOptions
): BatchRenameRow[] {
  let regexFailed = false;
  let pattern: RegExp | null = null;
  if (opts.findText && opts.useRegex) {
    try {
      pattern = new RegExp(opts.findText, "g");
    } catch {
      regexFailed = true;
    }
  }

  const template = opts.template.trim() ? opts.template : "{name}";
  const newExt = opts.extOverride.trim().replace(/^\.+/, "");
  const targetKeys: string[] = [];
  const counts = new Map<string, number>();

  const rows = entries.map((entry, i): BatchRenameRow => {
    const { base, ext } = splitNameAndExt(entry.name, entry.isDir);
    let working = base;
    if (pattern) {
      // `$1`, `$&` … are meant to work here: the user asked for a regular expression
      working = working.replace(pattern, opts.replaceText);
    } else if (opts.findText && !regexFailed) {
      working = working.split(opts.findText).join(opts.replaceText);
    }

    const nextBase = applyCase(
      expandTemplate(template, working, opts.startNum + i, ext),
      opts.caseMode
    );
    const nextExt = entry.isDir ? "" : newExt || ext;
    const newName = nextExt ? `${nextBase}.${nextExt}` : nextBase;

    // Search results come from many folders: names only clash within the same one
    const key = `${normalizePathKey(getParentDir(entry.path) ?? "")}|${newName.toLowerCase()}`;
    targetKeys.push(key);
    counts.set(key, (counts.get(key) ?? 0) + 1);

    return {
      entry,
      oldName: entry.name,
      newName,
      changed: newName !== entry.name,
      error: regexFailed ? "正規表現エラー" : validateBatchFilename(newName),
    };
  });

  rows.forEach((row, i) => {
    if (!row.error && (counts.get(targetKeys[i]) ?? 0) > 1) {
      row.error = "変更後の名前が重複しています";
    }
  });
  return rows;
}
