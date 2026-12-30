import type { GestureActionId, ShortcutActionId } from "./types";

export const PC_PATH = "::PC";

export const fileCollator = new Intl.Collator("ja", {
  numeric: true,
  sensitivity: "base",
});

/**
 * Next id for a request whose late answers must be recognized as outdated. The backend drops ids
 * lower than the last one it saw for a pane, so ids must keep growing when a pane is remounted and
 * even when the whole webview reloads: hence one shared counter that starts at the current time.
 */
let lastRequestId = Date.now();
export function nextRequestId(): number {
  lastRequestId = Math.max(lastRequestId + 1, Date.now());
  return lastRequestId;
}

/**
 * Uses single backslashes and drops the `\\?\` / `\\?\UNC\` prefix, so that every spelling of a
 * path is split and compared the same way. Paths without a plain equivalent are left alone.
 */
export function cleanWinPath(p: string): string {
  let s = p.trim().replace(/\//g, "\\");
  const prefix = /^\\\\\?\\(UNC\\)?/i.exec(s);
  if (prefix) {
    const rest = s.slice(prefix[0].length);
    if (prefix[1]) s = `\\\\${rest}`;
    else if (/^[a-zA-Z]:/.test(rest)) s = rest;
    else return s;
  }
  const isUnc = s.startsWith("\\\\");
  s = s.replace(/\\{2,}/g, "\\");
  return isUnc ? `\\${s}` : s;
}

/** Drive letter or `\\server\share` of a path, in lower case ("" if it has neither). */
export function getVolumeRoot(p: string): string {
  const clean = cleanWinPath(p);
  if (clean.startsWith("\\\\")) {
    const parts = clean.slice(2).split("\\").filter(Boolean);
    return parts.length >= 2
      ? `\\\\${parts[0]}\\${parts[1]}`.toLowerCase()
      : "";
  }
  return /^[a-zA-Z]:/.test(clean) ? clean.slice(0, 2).toLowerCase() : "";
}

export function joinPath(dir: string, name: string): string {
  return dir.endsWith("\\") ? `${dir}${name}` : `${dir}\\${name}`;
}

export function isPcPath(p: string): boolean {
  return p.trim().toLowerCase() === "::pc";
}

export function parseZipVirtualPath(
  p: string
): { zipPath: string; innerPath: string } | null {
  const trimmed = p.trim();
  const idx = trimmed.indexOf("::");
  if (idx <= 0) return null;
  const zipPart = trimmed.slice(0, idx).replace(/\//g, "\\").replace(/\\+$/, "");
  if (!zipPart.toLowerCase().endsWith(".zip")) return null;
  const innerRaw = trimmed
    .slice(idx + 2)
    .replace(/\//g, "\\")
    .replace(/^\\+|\\+$/g, "");
  return { zipPath: zipPart, innerPath: innerRaw };
}

export function isZipVirtualPath(p: string): boolean {
  return parseZipVirtualPath(p) !== null;
}

/** Archives can be browsed and extracted, but not changed. */
export const ZIP_READ_ONLY_MESSAGE = "ZIP の中は変更できません。展開してから編集してください";

export function toZipVirtualRoot(zipPath: string): string {
  const clean = zipPath.trim().replace(/\//g, "\\").replace(/\\+$/, "");
  return `${clean}::`;
}

export function isUncPath(p: string): boolean {
  const clean = cleanWinPath(p);
  return clean.startsWith("\\\\") && !clean.startsWith("\\\\?\\");
}

export function normalizePathKey(p: string): string {
  if (isPcPath(p)) return "::pc";
  const zp = parseZipVirtualPath(p);
  if (zp) {
    return `${cleanWinPath(zp.zipPath).toLowerCase()}::${zp.innerPath.toLowerCase()}`;
  }
  const clean = cleanWinPath(p);
  if (clean.startsWith("\\\\")) {
    const rest = clean.slice(2).replace(/\\+$/, "");
    return `\\\\${rest.toLowerCase()}`;
  }
  const stripped = clean.replace(/\\+$/, "");
  if (/^[a-zA-Z]:$/.test(stripped)) {
    return stripped.toLowerCase() + "\\";
  }
  return stripped.toLowerCase();
}

export function getTabTitle(path: string): string {
  if (isPcPath(path)) return "PC";
  const zp = parseZipVirtualPath(path);
  if (zp) {
    if (zp.innerPath) {
      const segs = zp.innerPath.split("\\").filter(Boolean);
      return segs[segs.length - 1] || zp.innerPath;
    }
    const zSegs = zp.zipPath.split("\\").filter(Boolean);
    return zSegs[zSegs.length - 1] || zp.zipPath;
  }
  const clean = cleanWinPath(path);
  if (clean.startsWith("\\\\")) {
    const parts = clean.slice(2).replace(/\\+$/, "").split("\\").filter(Boolean);
    if (parts.length === 0) return "\\\\";
    if (parts.length === 1) return `\\\\${parts[0]}`;
    if (parts.length === 2) return `\\\\${parts[0]}\\${parts[1]}`;
    return parts[parts.length - 1];
  }
  if (/^[a-zA-Z]:\\?$/.test(clean)) {
    return `ローカル ディスク (${clean.slice(0, 2).toUpperCase()})`;
  }
  const stripped = clean.replace(/\\+$/, "");
  const parts = stripped.split("\\");
  return parts[parts.length - 1] || stripped;
}

/** Folders and ZIP files can be opened as a location; the latter through their virtual root. */
export function toNavigablePaths(paths: string[], dirs: string[]): string[] {
  const dirKeys = new Set(dirs.map(normalizePathKey));
  const out: string[] = [];
  for (const p of paths) {
    if (dirKeys.has(normalizePathKey(p))) out.push(p);
    else if (!isZipVirtualPath(p) && /\.zip$/i.test(p.trim())) out.push(toZipVirtualRoot(p));
  }
  return out;
}

/** Items that dropping into `destDir` would really move: not `destDir` itself, nor its children. */
export function itemsOutsideDir(paths: string[], destDir: string): string[] {
  const destKey = normalizePathKey(destDir);
  return paths.filter((p) => {
    const parent = getParentDir(p);
    return parent === null || normalizePathKey(parent) !== destKey;
  });
}

/** Whether `path` is `ancestor` or lies below it. */
export function isSameOrInside(path: string, ancestor: string): boolean {
  const zip = parseZipVirtualPath(path);
  if (zip && !isZipVirtualPath(ancestor)) {
    return isSameOrInside(zip.zipPath, ancestor);
  }
  const a = normalizePathKey(ancestor);
  const p = normalizePathKey(path);
  return p === a || p.startsWith(/(\\|::)$/.test(a) ? a : `${a}\\`);
}

/**
 * What dropping `paths` on `destDir` should transfer. `blocked` means the target is one of the
 * items itself or lies inside one.
 */
export function planDrop(
  paths: string[],
  destDir: string,
  isMove: boolean
): { items: string[]; blocked: boolean } {
  if (paths.some((p) => isSameOrInside(destDir, p))) return { items: [], blocked: true };
  return { items: isMove ? itemsOutsideDir(paths, destDir) : paths, blocked: false };
}

export function getRenameSelectionEnd(name: string, isDir: boolean): number {
  if (isDir) return name.length;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return name.length;
  return dot;
}

export function splitBreadcrumbs(path: string): { label: string; path: string }[] {
  if (isPcPath(path)) {
    return [{ label: "PC", path: PC_PATH }];
  }
  const zp = parseZipVirtualPath(path);
  if (zp) {
    const zipParent = getParentDir(zp.zipPath);
    const baseCrumbs = zipParent && !isPcPath(zipParent) ? splitBreadcrumbs(zipParent) : [];
    const zipName = zp.zipPath.split("\\").filter(Boolean).pop() || zp.zipPath;
    const zipRoot = toZipVirtualRoot(zp.zipPath);
    const crumbs = [...baseCrumbs, { label: zipName, path: zipRoot }];
    if (zp.innerPath) {
      const segs = zp.innerPath.split("\\").filter(Boolean);
      let acc = "";
      for (const seg of segs) {
        acc = acc ? `${acc}\\${seg}` : seg;
        crumbs.push({ label: seg, path: `${zp.zipPath}::${acc}` });
      }
    }
    return crumbs;
  }
  const clean = cleanWinPath(path);
  if (!clean) return [];
  if (clean.startsWith("\\\\")) {
    const parts = clean.slice(2).replace(/\\+$/, "").split("\\").filter(Boolean);
    if (parts.length === 0) return [];
    const crumbs: { label: string; path: string }[] = [];
    if (parts.length >= 2) {
      let acc = `\\\\${parts[0]}\\${parts[1]}`;
      crumbs.push({ label: acc, path: acc });
      for (let i = 2; i < parts.length; i++) {
        acc = `${acc}\\${parts[i]}`;
        crumbs.push({ label: parts[i], path: acc });
      }
    } else {
      const root = `\\\\${parts[0]}`;
      crumbs.push({ label: root, path: root });
    }
    return crumbs;
  }
  const stripped = clean.replace(/\\+$/, "");
  const parts = stripped.split("\\").filter(Boolean);
  const crumbs: { label: string; path: string }[] = [];
  let acc = "";
  for (let i = 0; i < parts.length; i++) {
    if (i === 0 && parts[0].endsWith(":")) {
      acc = parts[0] + "\\";
      crumbs.push({ label: parts[0], path: acc });
    } else {
      acc = acc.endsWith("\\") ? acc + parts[i] : acc + "\\" + parts[i];
      crumbs.push({ label: parts[i], path: acc });
    }
  }
  return crumbs;
}

export function getParentDir(path: string): string | null {
  if (isPcPath(path)) return null;
  const zp = parseZipVirtualPath(path);
  if (zp) {
    if (!zp.innerPath) {
      return getParentDir(zp.zipPath);
    }
    const idx = zp.innerPath.lastIndexOf("\\");
    if (idx < 0) return toZipVirtualRoot(zp.zipPath);
    return `${zp.zipPath}::${zp.innerPath.slice(0, idx)}`;
  }
  const clean = cleanWinPath(path);
  if (!clean) return null;
  if (clean.startsWith("\\\\")) {
    const parts = clean.slice(2).replace(/\\+$/, "").split("\\").filter(Boolean);
    if (parts.length <= 2) return PC_PATH;
    return `\\\\${parts.slice(0, -1).join("\\")}`;
  }
  const stripped = clean.replace(/\\+$/, "");
  if (!stripped) return null;
  if (/^[a-zA-Z]:$/.test(stripped)) return PC_PATH;
  const idx = stripped.lastIndexOf("\\");
  if (idx < 0) return null;
  if (idx === 2 && stripped[1] === ":") return stripped.slice(0, 3);
  return stripped.slice(0, idx);
}

export function isDownloadsPath(
  path: string,
  downloadsPath?: string | null
): boolean {
  if (!path || isPcPath(path)) return false;
  const norm = normalizePathKey(path);
  if (downloadsPath && normalizePathKey(downloadsPath) === norm) {
    return true;
  }
  return /\\downloads$/i.test(norm) || /\\ダウンロード$/.test(norm);
}

export interface DateGroupBucket {
  id: string;
  label: string;
  order: number;
}

/**
 * Windows 11 Explorer Downloads-style date grouping:
 * 今日 / 昨日 / 今週に入って / 今月に入って / 先月 / 今年 / もっと前
 */
export function getDateGroupBucket(
  modifiedMs: number,
  now: Date = new Date()
): DateGroupBucket {
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const dayOfWeek = now.getDay();
  const startOfThisWeek = startOfToday - dayOfWeek * 24 * 60 * 60 * 1000;
  const startOfThisMonth = new Date(
    now.getFullYear(),
    now.getMonth(),
    1
  ).getTime();
  const startOfLastMonth = new Date(
    now.getFullYear(),
    now.getMonth() - 1,
    1
  ).getTime();
  const startOfThisYear = new Date(now.getFullYear(), 0, 1).getTime();

  if (modifiedMs >= startOfToday) {
    return { id: "today", label: "今日", order: 0 };
  }
  if (modifiedMs >= startOfYesterday) {
    return { id: "yesterday", label: "昨日", order: 1 };
  }
  if (modifiedMs >= startOfThisWeek) {
    return { id: "this_week", label: "今週に入って", order: 2 };
  }
  if (modifiedMs >= startOfThisMonth) {
    return { id: "this_month", label: "今月に入って", order: 3 };
  }
  if (modifiedMs >= startOfLastMonth) {
    return { id: "last_month", label: "先月", order: 4 };
  }
  if (modifiedMs >= startOfThisYear) {
    return { id: "this_year", label: "今年", order: 5 };
  }
  return { id: "older", label: "もっと前", order: 6 };
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 KB";
  if (bytes < 1024) return "1 KB";
  if (bytes < 1024 * 1024) {
    return `${Math.ceil(bytes / 1024).toLocaleString("ja-JP")} KB`;
  }
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const exp = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const val = bytes / Math.pow(1024, exp);
  if (val >= 100) return `${val.toFixed(0)} ${units[exp]}`;
  if (val >= 10) return `${val.toFixed(1)} ${units[exp]}`;
  return `${val.toFixed(2)} ${units[exp]}`;
}

export function formatSpeed(bps: number): string {
  if (bps <= 0) return "—";
  if (bps < 1024) return `${bps} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  if (bps < 1024 * 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${(bps / (1024 * 1024 * 1024)).toFixed(2)} GB/s`;
}

const dateFormatter = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

const timeFormatter = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export function formatDate(ms: number): string {
  if (!ms || ms <= 0) return "";
  return dateFormatter.format(new Date(ms));
}

export function formatTime(ms: number): string {
  if (!ms || ms <= 0) return "";
  return timeFormatter.format(new Date(ms));
}

export const GESTURE_ACTION_LABELS: Record<GestureActionId, string> = {
  "nav.back": "戻る",
  "nav.forward": "進む",
  "nav.up": "上のフォルダーへ",
  "nav.refresh": "最新の情報に更新",
  "tab.new": "新しいタブ",
  "tab.close": "タブを閉じる",
  "tab.reopen": "閉じたタブを復元",
  "tab.next": "次のタブへ",
  "tab.prev": "前のタブへ",
  "tab.pin": "タブのロック切替",
  "tab.dedupPane": "このペインの重複タブを削除",
  "tab.dedupAll": "重複タブを一括削除",
  "view.toggleFolderSize": "フォルダーサイズ表示の切替",
  "view.toggleHidden": "隠しファイルの表示切替",
  "layout.cycle": "画面分割レイアウト切替",
};

export function patternToArrows(pattern: string): string {
  const map: Record<string, string> = {
    L: "←",
    R: "→",
    U: "↑",
    D: "↓",
  };
  return pattern
    .split("")
    .map((c) => map[c] ?? c)
    .join(" ");
}

export function uid(prefix = "id"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

const IMAGE_EXT_SET = new Set([
  "png",
  "jpg",
  "jpeg",
  "jfif",
  "webp",
  "gif",
  "bmp",
  "ico",
  "tif",
  "tiff",
  "heic",
  "heif",
  "avif",
  "svg",
  "psd",
]);

const BROWSER_IMAGE_EXT_SET = new Set([
  "png",
  "jpg",
  "jpeg",
  "jfif",
  "webp",
  "gif",
  "bmp",
  "ico",
  "avif",
  "svg",
]);

const VIDEO_EXT_SET = new Set([
  "mp4",
  "mkv",
  "mov",
  "avi",
  "webm",
  "wmv",
  "m4v",
  "flv",
  "mpeg",
  "mpg",
  "ts",
  "m2ts",
  "mts",
  "3gp",
  "ogv",
]);

const BROWSER_VIDEO_EXT_SET = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);

const AUDIO_EXT_SET = new Set([
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "aac",
  "opus",
  "wma",
]);

const TEXT_EXT_SET = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "jsonc",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "log",
  "csv",
  "tsv",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "rs",
  "py",
  "go",
  "java",
  "kt",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "rb",
  "php",
  "sh",
  "bash",
  "ps1",
  "bat",
  "cmd",
  "sql",
  "dockerfile",
  "gitignore",
  "editorconfig",
  "lock",
]);

export function isImageExt(ext: string): boolean {
  return IMAGE_EXT_SET.has(ext.toLowerCase());
}

export function isBrowserImageExt(ext: string): boolean {
  return BROWSER_IMAGE_EXT_SET.has(ext.toLowerCase());
}

export function isVideoExt(ext: string): boolean {
  return VIDEO_EXT_SET.has(ext.toLowerCase());
}

export function isBrowserVideoExt(ext: string): boolean {
  return BROWSER_VIDEO_EXT_SET.has(ext.toLowerCase());
}

export function isAudioExt(ext: string): boolean {
  return AUDIO_EXT_SET.has(ext.toLowerCase());
}

export function isTextPreviewExt(ext: string, name?: string): boolean {
  if (TEXT_EXT_SET.has(ext.toLowerCase())) return true;
  if (!ext && name) {
    const low = name.toLowerCase();
    return (
      low === "readme" ||
      low === "license" ||
      low === "makefile" ||
      low === "dockerfile" ||
      low.startsWith(".")
    );
  }
  return false;
}

export function isZipExt(ext: string): boolean {
  return ext.toLowerCase() === "zip";
}

export function isPdfExt(ext: string): boolean {
  return ext.toLowerCase() === "pdf";
}

export function isMarkdownExt(ext: string): boolean {
  const lower = ext.toLowerCase();
  return lower === "md" || lower === "markdown";
}

export function isThumbnailMediaExt(ext: string): boolean {
  const lower = ext.toLowerCase();
  return IMAGE_EXT_SET.has(lower) || VIDEO_EXT_SET.has(lower);
}

export const DEFAULT_SHORTCUTS: Record<ShortcutActionId, string> = {
  commandPalette: "Ctrl+K",
  operationHistory: "Ctrl+H",
  focusAddress: "Ctrl+L",
  toggleDetails: "Alt+P",
  focusNextPane: "F6",
  newTab: "Ctrl+T",
  closeTab: "Ctrl+W",
  reopenTab: "Ctrl+Shift+T",
  newFolder: "Ctrl+Shift+N",
  quickPreview: "Space",
  sendCopyOtherPane: "Alt+C",
  sendMoveOtherPane: "Alt+M",
};

export const SHORTCUT_ACTION_LABELS: Record<ShortcutActionId, string> = {
  commandPalette: "コマンドパレット（クイック移動）",
  operationHistory: "操作履歴を表示",
  focusAddress: "アドレスバーにフォーカス",
  toggleDetails: "詳細ウィンドウ切替",
  focusNextPane: "次のペインへフォーカス移動",
  newTab: "新しいタブを開く",
  closeTab: "アクティブタブを閉じる",
  reopenTab: "閉じたタブを復元",
  newFolder: "新規フォルダー作成",
  quickPreview: "クイックプレビュー",
  sendCopyOtherPane: "選択項目を反対ペインへコピー",
  sendMoveOtherPane: "選択項目を反対ペインへ移動",
};

export function normalizeShortcutKeyName(key: string): string {
  if (key === " ") return "Space";
  if (key.length === 1) return key.toUpperCase();
  return key;
}

export function formatKeyboardEventToCombo(e: {
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  key: string;
}): string | null {
  const k = e.key;
  if (k === "Control" || k === "Shift" || k === "Alt" || k === "Meta") {
    return null;
  }
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(normalizeShortcutKeyName(k));
  return parts.join("+");
}

export function matchesShortcutCombo(
  e: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; key: string },
  combo: string
): boolean {
  const formatted = formatKeyboardEventToCombo(e);
  if (!formatted) return false;
  return formatted.toLowerCase() === combo.trim().toLowerCase();
}

/** Like `matchesShortcutCombo`, but also accepts the combo with Shift added ("backwards"). */
export function matchShortcutWithReverse(
  e: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; key: string },
  combo: string
): "forward" | "reverse" | null {
  if (matchesShortcutCombo(e, combo)) return "forward";
  const { ctrlKey, altKey, shiftKey, key } = e;
  return shiftKey && matchesShortcutCombo({ ctrlKey, altKey, shiftKey: false, key }, combo)
    ? "reverse"
    : null;
}
