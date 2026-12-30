import type { GestureActionId } from "./types";

export function normalizePathKey(p: string): string {
  const clean = p.trim().replace(/\//g, "\\").replace(/\\+$/, "");
  if (/^[a-zA-Z]:$/.test(clean)) {
    return clean.toLowerCase() + "\\";
  }
  return clean.toLowerCase();
}

export function getTabTitle(path: string): string {
  const clean = path.trim().replace(/\//g, "\\");
  if (/^[a-zA-Z]:\\?$/.test(clean)) {
    return `ローカル ディスク (${clean.slice(0, 2).toUpperCase()})`;
  }
  const stripped = clean.replace(/\\+$/, "");
  const parts = stripped.split("\\");
  return parts[parts.length - 1] || stripped;
}

export function splitBreadcrumbs(path: string): { label: string; path: string }[] {
  const clean = path.trim().replace(/\//g, "\\");
  if (!clean) return [];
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
  const clean = path.trim().replace(/\//g, "\\").replace(/\\+$/, "");
  if (!clean || /^[a-zA-Z]:$/.test(clean)) return null;
  const idx = clean.lastIndexOf("\\");
  if (idx < 0) return null;
  if (idx === 2 && clean[1] === ":") return clean.slice(0, 3);
  return clean.slice(0, idx);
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

const dateFormatter = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDate(ms: number): string {
  if (!ms || ms <= 0) return "";
  return dateFormatter.format(new Date(ms));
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
  "tab.pin": "タブのピン止め切替",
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
