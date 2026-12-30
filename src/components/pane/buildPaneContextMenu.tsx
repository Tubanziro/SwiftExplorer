import React from "react";
import {
  Archive,
  ArrowRightLeft,
  ClipboardCopy,
  ClipboardPaste,
  ExternalLink,
  Eye,
  FilePlus,
  FolderOpen,
  FolderOutput,
  FolderPlus,
  Info,
  Pencil,
  RefreshCw,
  Scissors,
  Terminal,
  Trash2,
} from "lucide-react";
import { api } from "../../api";
import type { DriveInfo, FileEntry, PaneState } from "../../types";
import { getParentDir, isZipExt, isZipVirtualPath, normalizePathKey } from "../../utils";
import type { ContextMenuItem } from "../ContextMenu";

export interface BuildFileContextMenuParams {
  entry?: FileEntry;
  paneId: string;
  activePath: string;
  isRecursiveSearchActive: boolean;
  effectiveSelection: Set<string>;
  allPanes: PaneState[];
  otherPanes: PaneState[];
  onOpenEntry: (entry: FileEntry, newTab: boolean) => void;
  onRevealSearchResult: (parentDir: string, entryPath: string) => void;
  onQuickPreview: () => void;
  onNavigatePane: (paneId: string, path: string) => void;
  onViewZip: (zipPath: string) => void;
  onExtractZip: (entry: FileEntry) => void;
  onSendToOtherPane: (isMove: boolean) => void;
  onCopyOrCut: (paths: string[], mode: "copy" | "cut") => void;
  onPaste: () => void;
  onStartCreate: (kind: "folder" | "file") => void;
  onBatchRename: () => void;
  onStartRename: (entry: FileEntry) => void;
  onDelete: (permanent: boolean) => void;
  onRefreshPane: () => void;
  onPushToast: (msg: string, kind: "info" | "success" | "error") => void;
}

export function buildFileContextMenuItems(
  p: BuildFileContextMenuParams
): ContextMenuItem[] {
  const { entry, effectiveSelection, allPanes, otherPanes } = p;
  const items: ContextMenuItem[] = [];
  // Windows cannot open, show or describe what is inside a ZIP, and nothing is changed there
  const inZip = isZipVirtualPath(entry?.path ?? p.activePath);
  const shellAction = (action: (path: string) => Promise<void>, path: string) => {
    action(path).catch((err) => p.onPushToast(String(err), "error"));
  };

  if (entry) {
    items.push({
      label: "開く",
      icon: <FolderOpen size={13} />,
      shortcut: "Enter",
      onClick: () => p.onOpenEntry(entry, false),
    });
    if (p.isRecursiveSearchActive) {
      const fileParent = getParentDir(entry.path);
      if (fileParent) {
        items.push({
          label: "ファイルの場所を開く",
          icon: <FolderOutput size={13} />,
          onClick: () => p.onRevealSearchResult(fileParent, entry.path),
        });
      }
    }
    items.push({
      label: "クイックプレビュー",
      icon: <Eye size={13} />,
      shortcut: "Space",
      onClick: () => p.onQuickPreview(),
    });
    if (entry.isDir) {
      items.push({
        label: "新しいタブで開く",
        icon: <FolderPlus size={13} />,
        onClick: () => p.onOpenEntry(entry, true),
      });
      for (const op of otherPanes) {
        const num = allPanes.findIndex((x) => x.id === op.id) + 1;
        items.push({
          label: `ペイン ${num} で開く`,
          onClick: () => p.onNavigatePane(op.id, entry.path),
        });
      }
    }
    if (!entry.isDir && isZipExt(entry.extension)) {
      items.push(
        { type: "separator" },
        {
          label: "ZIP の中身を見る",
          icon: <Archive size={13} />,
          onClick: () => p.onViewZip(entry.path),
        },
        {
          label: "ZIP をフォルダーに展開",
          icon: <FolderOutput size={13} />,
          onClick: () => p.onExtractZip(entry),
        }
      );
    }
    items.push(
      { type: "separator" },
      {
        label: "反対ペインへコピー",
        icon: <ArrowRightLeft size={13} />,
        shortcut: "Alt+C",
        disabled: otherPanes.length === 0,
        onClick: () => p.onSendToOtherPane(false),
      },
      {
        label: "反対ペインへ移動",
        icon: <ArrowRightLeft size={13} />,
        shortcut: "Alt+M",
        disabled: otherPanes.length === 0,
        onClick: () => p.onSendToOtherPane(true),
      },
      { type: "separator" },
      {
        label: "切り取り",
        icon: <Scissors size={13} />,
        shortcut: "Ctrl+X",
        onClick: () => p.onCopyOrCut(Array.from(effectiveSelection), "cut"),
      },
      {
        label: "コピー",
        icon: <ClipboardCopy size={13} />,
        shortcut: "Ctrl+C",
        onClick: () => p.onCopyOrCut(Array.from(effectiveSelection), "copy"),
      }
    );
  }

  items.push({
    label: "貼り付け",
    disabled: inZip,
    icon: <ClipboardPaste size={13} />,
    shortcut: "Ctrl+V",
    onClick: () => p.onPaste(),
  });

  items.push(
    { type: "separator" },
    {
      label: "新規フォルダー",
      disabled: inZip,
      icon: <FolderPlus size={13} />,
      onClick: () => p.onStartCreate("folder"),
    },
    {
      label: "新規テキスト ドキュメント",
      disabled: inZip,
      icon: <FilePlus size={13} />,
      onClick: () => p.onStartCreate("file"),
    }
  );

  if (entry) {
    items.push(
      { type: "separator" },
      {
        label: effectiveSelection.size > 1 ? "一括リネーム..." : "名前の変更",
        icon: <Pencil size={13} />,
        disabled: inZip,
        shortcut: "F2",
        onClick: () =>
          effectiveSelection.size > 1 ? p.onBatchRename() : p.onStartRename(entry),
      },
      {
        label: "パスのコピー",
        onClick: () => {
          navigator.clipboard
            .writeText(Array.from(effectiveSelection).join("\n"))
            .catch(() => {});
          p.onPushToast("パスをコピーしました", "info");
        },
      },
      {
        label: "ターミナルで開く",
        icon: <Terminal size={13} />,
        disabled: inZip,
        onClick: () =>
          shellAction(api.openTerminal, entry.isDir ? entry.path : p.activePath),
      },
      {
        label: "Windows エクスプローラーで開く",
        icon: <ExternalLink size={13} />,
        disabled: inZip,
        onClick: () => shellAction(api.openInWindowsExplorer, entry.path),
      },
      { type: "separator" },
      {
        label: "ゴミ箱へ移動",
        disabled: inZip,
        icon: <Trash2 size={13} />,
        shortcut: "Delete",
        danger: true,
        onClick: () => p.onDelete(false),
      },
      {
        label: "完全に削除",
        disabled: inZip,
        icon: <Trash2 size={13} />,
        shortcut: "Shift+Del",
        danger: true,
        onClick: () => p.onDelete(true),
      },
      { type: "separator" },
      {
        label: "プロパティ",
        icon: <Info size={13} />,
        disabled: inZip,
        onClick: () => shellAction(api.showProperties, entry.path),
      }
    );
  } else {
    items.push(
      { type: "separator" },
      {
        label: "最新の情報に更新",
        icon: <RefreshCw size={13} />,
        shortcut: "F5",
        onClick: () => p.onRefreshPane(),
      },
      {
        label: "ターミナルで開く",
        icon: <Terminal size={13} />,
        disabled: inZip,
        onClick: () => shellAction(api.openTerminal, p.activePath),
      },
      {
        label: "Windows エクスプローラーで開く",
        icon: <ExternalLink size={13} />,
        disabled: inZip,
        onClick: () => shellAction(api.openInWindowsExplorer, p.activePath),
      },
      { type: "separator" },
      {
        label: "プロパティ",
        icon: <Info size={13} />,
        disabled: inZip,
        onClick: () => shellAction(api.showProperties, p.activePath),
      }
    );
  }

  return items;
}

export function buildDriveContextMenuItems(params: {
  drive: DriveInfo;
  paneId: string;
  allPanes: PaneState[];
  otherPanes: PaneState[];
  onNavigate: (paneId: string, path: string) => void;
  onOpenNewTab: (paneId: string, path: string) => void;
}): ContextMenuItem[] {
  const { drive, paneId, allPanes, otherPanes, onNavigate, onOpenNewTab } = params;
  const items: ContextMenuItem[] = [
    {
      label: "開く",
      icon: <FolderOpen size={13} />,
      onClick: () => onNavigate(paneId, drive.path),
    },
    {
      label: "新しいタブで開く",
      icon: <FolderPlus size={13} />,
      onClick: () => onOpenNewTab(paneId, drive.path),
    },
  ];
  for (const op of otherPanes) {
    const num = allPanes.findIndex((p) => p.id === op.id) + 1;
    items.push({
      label: `ペイン ${num} で開く`,
      onClick: () => onNavigate(op.id, drive.path),
    });
  }
  items.push(
    { type: "separator" },
    {
      label: "ターミナルで開く",
      icon: <Terminal size={13} />,
      onClick: () => {
        api.openTerminal(drive.path).catch(() => {});
      },
    },
    {
      label: "Windows エクスプローラーで開く",
      icon: <ExternalLink size={13} />,
      onClick: () => {
        api.openInWindowsExplorer(drive.path).catch(() => {});
      },
    },
    { type: "separator" },
    {
      label: "プロパティ",
      icon: <Info size={13} />,
      onClick: () => {
        api.showProperties(drive.path).catch(() => {});
      },
    }
  );
  return items;
}

export { normalizePathKey };
