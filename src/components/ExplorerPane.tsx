import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  ClipboardPaste,
  Cloud,
  ExternalLink,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Info,
  Pencil,
  RefreshCw,
  Scissors,
  Terminal,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import type {
  DriveInfo,
  FileEntry,
  PaneState,
  QuickAccessItem,
  SortField,
} from "../types";
import { useExplorerStore, visiblePaneCount } from "../store/explorerStore";
import { formatBytes, formatDate, normalizePathKey } from "../utils";
import { TabBar } from "./TabBar";
import { PaneTree } from "./PaneTree";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";

interface FolderSizeInfo {
  size: number;
  fileCount: number;
  dirCount: number;
}

interface ExplorerPaneProps {
  pane: PaneState;
  isActive: boolean;
  quickItems: QuickAccessItem[];
  drives: DriveInfo[];
  pathIcons: Record<string, string>;
}

export const ExplorerPane: React.FC<ExplorerPaneProps> = ({
  pane,
  isActive,
  quickItems,
  drives,
  pathIcons,
}) => {
  const showHidden = useExplorerStore((s) => s.showHidden);
  const showFolderSizes = useExplorerStore((s) => s.showFolderSizes);
  const showTreePane = useExplorerStore((s) => s.showTreePane);
  const layout = useExplorerStore((s) => s.layout);
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const clipboard = useExplorerStore((s) => s.clipboard);
  const shellTypes = useExplorerStore((s) => s.shellTypes);
  const pendingCommand = useExplorerStore((s) => s.pendingCommand);
  const refreshCounter = useExplorerStore(
    (s) => s.refreshCounters[pane.id] ?? 0
  );

  const setActivePane = useExplorerStore((s) => s.setActivePane);
  const setPaneSelection = useExplorerStore((s) => s.setPaneSelection);
  const setPaneStatus = useExplorerStore((s) => s.setPaneStatus);
  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const openTab = useExplorerStore((s) => s.openTab);
  const goBack = useExplorerStore((s) => s.goBack);
  const goForward = useExplorerStore((s) => s.goForward);
  const setTabSort = useExplorerStore((s) => s.setTabSort);
  const setClipboard = useExplorerStore((s) => s.setClipboard);
  const triggerPaneRefresh = useExplorerStore((s) => s.triggerPaneRefresh);
  const mergeShellTypes = useExplorerStore((s) => s.mergeShellTypes);
  const pushToast = useExplorerStore((s) => s.pushToast);

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const activeTab = useMemo(
    () => pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0],
    [pane.tabs, pane.activeTabId]
  );

  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fixed-width columns (never artificially stretched across viewport!)
  // Order matches the user's Tablacus reference: 名前 | サイズ | 項目の種類 | 更新日時
  const [colWidths, setColWidths] = useState({
    name: 225,
    size: 84,
    type: 120,
    modified: 132,
  });

  const [folderSizes, setFolderSizes] = useState<Record<string, FolderSizeInfo>>(
    {}
  );
  const [calculatingDirs, setCalculatingDirs] = useState<Set<string>>(new Set());

  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [lastSelectedIdx, setLastSelectedIdx] = useState<number>(-1);

  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [creatingKind, setCreatingKind] = useState<"folder" | "file" | null>(
    null
  );
  const [createDraft, setCreateDraft] = useState("");

  const [dropPaneActive, setDropPaneActive] = useState(false);
  const [dropFolderPath, setDropFolderPath] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(500);

  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef<number>(0);
  const handledCmdSeqRef = useRef<number>(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((items) => {
      for (const item of items) {
        setContainerWidth(Math.max(200, item.contentRect.width));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setPaneSelection(pane.id, Array.from(selectedPaths));
  }, [pane.id, selectedPaths, setPaneSelection]);

  useEffect(() => {
    setRenamingPath(null);
    setSelectedPaths(new Set());
    setLastSelectedIdx(-1);
  }, [activeTab.path, activeTab.id, activeGroupId]);

  // Load directory contents + Windows shell icons/type names + async folder sizes
  useEffect(() => {
    let cancelled = false;
    const reqId = ++requestIdRef.current;

    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.listDirectory(activeTab.path, showHidden);
        if (cancelled || reqId !== requestIdRef.current) return;

        setEntries(res.entries);
        setParentPath(res.parent);
        setFolderSizes({});

        const existingTypes = useExplorerStore.getState().shellTypes;
        const missingExts = Array.from(
          new Set(
            res.entries
              .filter((e) => !e.isDir && e.extension)
              .map((e) => e.extension)
              .filter((ext) => !existingTypes[ext])
          )
        );
        if (
          missingExts.length > 0 ||
          !existingTypes["__dir__"] ||
          !existingTypes["__file__"]
        ) {
          api
            .getShellTypes(missingExts)
            .then((types) => {
              if (!cancelled) mergeShellTypes(types);
            })
            .catch(() => {});
        }

        const dirPaths = res.entries.filter((e) => e.isDir).map((e) => e.path);
        if (showFolderSizes && dirPaths.length > 0) {
          setCalculatingDirs(new Set(dirPaths.map(normalizePathKey)));
          api
            .requestFolderSizes(pane.id, reqId, dirPaths, false)
            .catch(() => {});
        } else {
          setCalculatingDirs(new Set());
          api.cancelFolderSizes(pane.id).catch(() => {});
        }
      } catch (err) {
        if (cancelled) return;
        setEntries([]);
        setError(String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [
    activeTab.path,
    showHidden,
    showFolderSizes,
    refreshCounter,
    pane.id,
    activeGroupId,
    mergeShellTypes,
  ]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    api
      .onFolderSizeUpdate((ev) => {
        if (ev.paneId !== pane.id || ev.requestId !== requestIdRef.current) {
          return;
        }
        const key = normalizePathKey(ev.path);
        setFolderSizes((prev) => ({
          ...prev,
          [key]: {
            size: ev.size,
            fileCount: ev.fileCount,
            dirCount: ev.dirCount,
          },
        }));
        setCalculatingDirs((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      unlisten?.();
    };
  }, [pane.id]);

  const displayedEntries = useMemo(() => {
    const q = activeTab.filterQuery.trim().toLowerCase();
    const filtered = q
      ? entries.filter((e) => e.name.toLowerCase().includes(q))
      : entries;

    const dirMult = activeTab.sortDir === "asc" ? 1 : -1;
    const collator = new Intl.Collator("ja", {
      numeric: true,
      sensitivity: "base",
    });

    return [...filtered].sort((a, b) => {
      if (activeTab.sortField !== "size" && a.isDir !== b.isDir) {
        return a.isDir ? -1 : 1;
      }
      let cmp = 0;
      switch (activeTab.sortField) {
        case "name":
          cmp = collator.compare(a.name, b.name);
          break;
        case "size": {
          const sa = a.isDir
            ? folderSizes[normalizePathKey(a.path)]?.size ?? -1
            : a.size;
          const sb = b.isDir
            ? folderSizes[normalizePathKey(b.path)]?.size ?? -1
            : b.size;
          cmp = sa - sb;
          break;
        }
        case "type": {
          const ta = a.isDir
            ? shellTypes["__dir__"]?.typeName ?? "ファイル フォルダー"
            : shellTypes[a.extension]?.typeName ?? a.extension;
          const tb = b.isDir
            ? shellTypes["__dir__"]?.typeName ?? "ファイル フォルダー"
            : shellTypes[b.extension]?.typeName ?? b.extension;
          cmp = collator.compare(ta, tb);
          break;
        }
        case "modified":
          cmp = a.modifiedMs - b.modifiedMs;
          break;
      }
      if (cmp === 0) return collator.compare(a.name, b.name);
      return cmp * dirMult;
    });
  }, [
    entries,
    activeTab.filterQuery,
    activeTab.sortField,
    activeTab.sortDir,
    folderSizes,
    shellTypes,
  ]);

  const selectedBytes = useMemo(() => {
    let total = 0;
    for (const e of displayedEntries) {
      if (!selectedPaths.has(e.path)) continue;
      total += e.isDir
        ? folderSizes[normalizePathKey(e.path)]?.size ?? 0
        : e.size;
    }
    return total;
  }, [displayedEntries, selectedPaths, folderSizes]);

  // Publish summary to the thin bottom window footer
  useEffect(() => {
    setPaneStatus(pane.id, {
      totalItems: displayedEntries.length,
      selectedCount: selectedPaths.size,
      selectedBytes,
      calculatingCount: calculatingDirs.size,
      parentPath,
    });
  }, [
    pane.id,
    displayedEntries.length,
    selectedPaths.size,
    selectedBytes,
    calculatingDirs.size,
    parentPath,
    setPaneStatus,
  ]);

  const viewMode = activeTab.viewMode;
  const tileWidth = viewMode === "large" ? 116 : 92;
  const tileRowHeight = viewMode === "large" ? 108 : 88;
  const gridCols = Math.max(1, Math.floor((containerWidth - 18) / (tileWidth + 4)));
  const virtualCount =
    viewMode === "details"
      ? displayedEntries.length
      : Math.ceil(displayedEntries.length / gridCols);

  const rowVirtualizer = useVirtualizer({
    count: virtualCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => (viewMode === "details" ? 22 : tileRowHeight),
    overscan: 14,
  });

  useEffect(() => {
    rowVirtualizer.measure();
  }, [viewMode, gridCols, rowVirtualizer]);

  const openEntry = useCallback(
    async (entry: FileEntry, newTab = false) => {
      if (entry.isDir) {
        if (newTab) openTab(pane.id, entry.path, { activate: true });
        else navigateTab(pane.id, entry.path);
      } else {
        try {
          await api.openPath(entry.path);
        } catch (err) {
          pushToast(String(err), "error");
        }
      }
    },
    [navigateTab, openTab, pane.id, pushToast]
  );

  const goUpLevel = useCallback(() => {
    if (parentPath) {
      navigateTab(pane.id, parentPath);
    }
  }, [parentPath, navigateTab, pane.id]);

  const handleRowClick = (
    e: React.MouseEvent,
    entry: FileEntry,
    index: number
  ) => {
    setActivePane(pane.id);
    if (e.shiftKey && lastSelectedIdx >= 0) {
      const start = Math.min(lastSelectedIdx, index);
      const end = Math.max(lastSelectedIdx, index);
      const next = new Set(e.ctrlKey ? selectedPaths : []);
      for (let i = start; i <= end; i++) {
        next.add(displayedEntries[i].path);
      }
      setSelectedPaths(next);
    } else if (e.ctrlKey) {
      const next = new Set(selectedPaths);
      if (next.has(entry.path)) next.delete(entry.path);
      else next.add(entry.path);
      setSelectedPaths(next);
      setLastSelectedIdx(index);
    } else {
      setSelectedPaths(new Set([entry.path]));
      setLastSelectedIdx(index);
    }
  };

  const getSelectedList = useCallback(
    (): string[] => Array.from(selectedPaths),
    [selectedPaths]
  );

  const doCopyOrCut = useCallback(
    (mode: "copy" | "cut") => {
      const list = getSelectedList();
      if (list.length === 0) return;
      setClipboard({ mode, paths: list });
      pushToast(
        `${list.length} 件を${mode === "copy" ? "コピー" : "切り取り"}しました`,
        "info"
      );
    },
    [getSelectedList, setClipboard, pushToast]
  );

  const doPaste = useCallback(async () => {
    const clip = useExplorerStore.getState().clipboard;
    if (!clip || clip.paths.length === 0) return;
    try {
      const res = await api.copyOrMoveItems(
        clip.paths,
        activeTab.path,
        clip.mode === "cut"
      );
      if (clip.mode === "cut") setClipboard(null);
      pushToast(res.message, "success");
      triggerPaneRefresh();
    } catch (err) {
      pushToast(String(err), "error");
    }
  }, [activeTab.path, setClipboard, pushToast, triggerPaneRefresh]);

  const doDelete = useCallback(
    async (permanent: boolean) => {
      const list = getSelectedList();
      if (list.length === 0) return;
      if (permanent) {
        const ok = window.confirm(
          `${list.length} 件を完全に削除しますか？この操作は元に戻せません。`
        );
        if (!ok) return;
      }
      try {
        const res = await api.deleteItems(list, permanent);
        setSelectedPaths(new Set());
        pushToast(res.message, "success");
        triggerPaneRefresh();
      } catch (err) {
        pushToast(String(err), "error");
      }
    },
    [getSelectedList, pushToast, triggerPaneRefresh]
  );

  const startRename = useCallback(
    (entry?: FileEntry) => {
      const target =
        entry ?? displayedEntries.find((e) => selectedPaths.has(e.path));
      if (!target) return;
      setRenamingPath(target.path);
      setRenameDraft(target.name);
    },
    [displayedEntries, selectedPaths]
  );

  // Execute pull-down menu commands
  useEffect(() => {
    if (!pendingCommand || pendingCommand.paneId !== pane.id) return;
    if (pendingCommand.seq === handledCmdSeqRef.current) return;
    handledCmdSeqRef.current = pendingCommand.seq;

    switch (pendingCommand.type) {
      case "newFolder":
        setCreatingKind("folder");
        setCreateDraft("新しいフォルダー");
        break;
      case "newFile":
        setCreatingKind("file");
        setCreateDraft("新しいテキスト ドキュメント.txt");
        break;
      case "copy":
        doCopyOrCut("copy");
        break;
      case "cut":
        doCopyOrCut("cut");
        break;
      case "paste":
        doPaste();
        break;
      case "rename":
        startRename();
        break;
      case "delete":
        doDelete(false);
        break;
      case "deletePermanent":
        doDelete(true);
        break;
      case "selectAll":
        setSelectedPaths(new Set(displayedEntries.map((i) => i.path)));
        break;
      case "openSelected": {
        const first = displayedEntries.find((e) => selectedPaths.has(e.path));
        if (first) openEntry(first, false);
        break;
      }
      case "openExplorer": {
        const first = getSelectedList()[0] ?? activeTab.path;
        api.openInWindowsExplorer(first).catch(() => {});
        break;
      }
      case "openTerminal":
        api.openTerminal(activeTab.path).catch(() => {});
        break;
      case "properties": {
        const first = getSelectedList()[0] ?? activeTab.path;
        api.showProperties(first).catch(() => {});
        break;
      }
    }
  }, [
    pendingCommand,
    pane.id,
    activeTab.path,
    displayedEntries,
    selectedPaths,
    doCopyOrCut,
    doPaste,
    startRename,
    doDelete,
    openEntry,
    getSelectedList,
  ]);

  const commitRename = async () => {
    if (!renamingPath) return;
    const oldPath = renamingPath;
    const newName = renameDraft.trim();
    setRenamingPath(null);
    if (!newName) return;
    try {
      const res = await api.renameItem(oldPath, newName);
      pushToast(res.message, "success");
      triggerPaneRefresh();
    } catch (err) {
      pushToast(String(err), "error");
    }
  };

  const commitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!creatingKind) return;
    const name = createDraft.trim();
    const kind = creatingKind;
    setCreatingKind(null);
    setCreateDraft("");
    if (!name) return;
    try {
      const res =
        kind === "folder"
          ? await api.createFolder(activeTab.path, name)
          : await api.createFile(activeTab.path, name);
      pushToast(res.message, "success");
      triggerPaneRefresh();
    } catch (err) {
      pushToast(String(err), "error");
    }
  };

  const startColResize = (
    col: "name" | "size" | "type" | "modified",
    e: React.MouseEvent
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = colWidths[col];
    const minW = col === "name" ? 100 : 56;
    const onMove = (ev: MouseEvent) => {
      setColWidths((prev) => ({
        ...prev,
        [col]: Math.max(minW, Math.min(600, startW + ev.clientX - startX)),
      }));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (renamingPath || creatingKind) return;
    if ((e.target as HTMLElement)?.tagName === "INPUT") return;

    if (e.key === "Enter") {
      const first = displayedEntries.find((item) => selectedPaths.has(item.path));
      if (first) openEntry(first, e.ctrlKey);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      goUpLevel();
    } else if (e.altKey && e.key === "ArrowLeft") {
      e.preventDefault();
      goBack(pane.id);
    } else if (e.altKey && e.key === "ArrowRight") {
      e.preventDefault();
      goForward(pane.id);
    } else if (e.altKey && e.key === "ArrowUp") {
      e.preventDefault();
      goUpLevel();
    } else if (e.key === "F2") {
      e.preventDefault();
      startRename();
    } else if (e.key === "F5") {
      e.preventDefault();
      triggerPaneRefresh(pane.id);
    } else if (e.key === "Delete") {
      e.preventDefault();
      doDelete(e.shiftKey);
    } else if (e.ctrlKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      doCopyOrCut("copy");
    } else if (e.ctrlKey && e.key.toLowerCase() === "x") {
      e.preventDefault();
      doCopyOrCut("cut");
    } else if (e.ctrlKey && e.key.toLowerCase() === "v") {
      e.preventDefault();
      doPaste();
    } else if (e.ctrlKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelectedPaths(new Set(displayedEntries.map((i) => i.path)));
    } else if (e.ctrlKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      document.getElementById("global-filter-input")?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (displayedEntries.length === 0) return;
      const step = viewMode === "details" ? 1 : gridCols;
      const delta = e.key === "ArrowDown" ? step : -step;
      const nextIdx = Math.max(
        0,
        Math.min(
          displayedEntries.length - 1,
          (lastSelectedIdx < 0 ? 0 : lastSelectedIdx) + delta
        )
      );
      setSelectedPaths(new Set([displayedEntries[nextIdx].path]));
      setLastSelectedIdx(nextIdx);
      rowVirtualizer.scrollToIndex(
        viewMode === "details" ? nextIdx : Math.floor(nextIdx / gridCols),
        { align: "auto" }
      );
    }
  };

  const handleFileDragStart = (e: React.DragEvent, entry: FileEntry) => {
    const paths = selectedPaths.has(entry.path)
      ? Array.from(selectedPaths)
      : [entry.path];
    e.dataTransfer.setData(
      "application/x-swiftexplorer-files",
      JSON.stringify({ paths, fromDir: activeTab.path })
    );
    e.dataTransfer.effectAllowed = "copyMove";
  };

  const executeFileDrop = async (e: React.DragEvent, destDir: string) => {
    const raw = e.dataTransfer.getData("application/x-swiftexplorer-files");
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    setDropPaneActive(false);
    setDropFolderPath(null);
    try {
      const { paths, fromDir } = JSON.parse(raw) as {
        paths: string[];
        fromDir: string;
      };
      if (
        normalizePathKey(fromDir) === normalizePathKey(destDir) &&
        !e.ctrlKey
      ) {
        return;
      }
      const res = await api.copyOrMoveItems(paths, destDir, !e.ctrlKey);
      pushToast(res.message, "success");
      triggerPaneRefresh();
    } catch (err) {
      pushToast(String(err), "error");
    }
  };

  const openFileContextMenu = (e: React.MouseEvent, entry?: FileEntry) => {
    e.preventDefault();
    e.stopPropagation();
    setActivePane(pane.id);

    let effectiveSelection = selectedPaths;
    if (entry && !selectedPaths.has(entry.path)) {
      effectiveSelection = new Set([entry.path]);
      setSelectedPaths(effectiveSelection);
    }

    const otherPanes = activeGroup.panes
      .slice(0, visiblePaneCount(layout))
      .filter((p) => p.id !== pane.id);

    const items: ContextMenuItem[] = [];

    if (entry) {
      items.push({
        label: "開く",
        icon: <FolderOpen size={13} />,
        shortcut: "Enter",
        onClick: () => openEntry(entry, false),
      });
      if (entry.isDir) {
        items.push({
          label: "新しいタブで開く",
          icon: <FolderPlus size={13} />,
          onClick: () => openEntry(entry, true),
        });
        for (const op of otherPanes) {
          const num = activeGroup.panes.findIndex((p) => p.id === op.id) + 1;
          items.push({
            label: `ペイン ${num} で開く`,
            onClick: () => navigateTab(op.id, entry.path),
          });
        }
      }
      items.push(
        { type: "separator" },
        {
          label: "切り取り",
          icon: <Scissors size={13} />,
          shortcut: "Ctrl+X",
          onClick: () =>
            setClipboard({
              mode: "cut",
              paths: Array.from(effectiveSelection),
            }),
        },
        {
          label: "コピー",
          icon: <ClipboardCopy size={13} />,
          shortcut: "Ctrl+C",
          onClick: () =>
            setClipboard({
              mode: "copy",
              paths: Array.from(effectiveSelection),
            }),
        }
      );
    }

    items.push({
      label: "貼り付け",
      icon: <ClipboardPaste size={13} />,
      shortcut: "Ctrl+V",
      disabled: !clipboard || clipboard.paths.length === 0,
      onClick: () => doPaste(),
    });

    items.push(
      { type: "separator" },
      {
        label: "新規フォルダー",
        icon: <FolderPlus size={13} />,
        onClick: () => {
          setCreatingKind("folder");
          setCreateDraft("新しいフォルダー");
        },
      },
      {
        label: "新規テキスト ドキュメント",
        icon: <FilePlus size={13} />,
        onClick: () => {
          setCreatingKind("file");
          setCreateDraft("新しいテキスト ドキュメント.txt");
        },
      }
    );

    if (entry) {
      items.push(
        { type: "separator" },
        {
          label: "名前の変更",
          icon: <Pencil size={13} />,
          shortcut: "F2",
          onClick: () => startRename(entry),
        },
        {
          label: "パスのコピー",
          onClick: () => {
            navigator.clipboard.writeText(
              Array.from(effectiveSelection).join("\n")
            );
            pushToast("パスをコピーしました", "info");
          },
        },
        {
          label: "ターミナルで開く",
          icon: <Terminal size={13} />,
          onClick: () =>
            api.openTerminal(entry.isDir ? entry.path : activeTab.path),
        },
        {
          label: "Windows エクスプローラーで開く",
          icon: <ExternalLink size={13} />,
          onClick: () => api.openInWindowsExplorer(entry.path),
        },
        { type: "separator" },
        {
          label: "ゴミ箱へ移動",
          icon: <Trash2 size={13} />,
          shortcut: "Delete",
          danger: true,
          onClick: () => doDelete(false),
        },
        {
          label: "完全に削除",
          icon: <Trash2 size={13} />,
          shortcut: "Shift+Del",
          danger: true,
          onClick: () => doDelete(true),
        },
        { type: "separator" },
        {
          label: "プロパティ",
          icon: <Info size={13} />,
          onClick: () => api.showProperties(entry.path),
        }
      );
    } else {
      items.push(
        { type: "separator" },
        {
          label: "最新の情報に更新",
          icon: <RefreshCw size={13} />,
          shortcut: "F5",
          onClick: () => triggerPaneRefresh(pane.id),
        },
        {
          label: "ターミナルで開く",
          icon: <Terminal size={13} />,
          onClick: () => api.openTerminal(activeTab.path),
        },
        {
          label: "Windows エクスプローラーで開く",
          icon: <ExternalLink size={13} />,
          onClick: () => api.openInWindowsExplorer(activeTab.path),
        },
        { type: "separator" },
        {
          label: "プロパティ",
          icon: <Info size={13} />,
          onClick: () => api.showProperties(activeTab.path),
        }
      );
    }

    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const renderSortChevron = (field: SortField) => {
    if (activeTab.sortField !== field) return null;
    return activeTab.sortDir === "asc" ? (
      <ChevronUp size={11} />
    ) : (
      <ChevronDown size={11} />
    );
  };

  const cutSet = useMemo(() => {
    if (!clipboard || clipboard.mode !== "cut") return new Set<string>();
    return new Set(clipboard.paths.map(normalizePathKey));
  }, [clipboard]);

  const totalColsWidth =
    colWidths.name + colWidths.size + colWidths.type + colWidths.modified;

  return (
    <section
      data-pane-id={pane.id}
      className={`pane${isActive ? " active" : ""}${
        dropPaneActive ? " drop-target" : ""
      }`}
      onMouseDown={() => {
        if (!isActive) setActivePane(pane.id);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("application/x-swiftexplorer-files")) {
          e.preventDefault();
          setDropPaneActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDropPaneActive(false);
          setDropFolderPath(null);
        }
      }}
      onDrop={(e) => executeFileDrop(e, activeTab.path)}
    >
      {/* Compact Per-Pane Tab Bar */}
      <TabBar pane={pane} />

      <div className="pane-body">
        {/* Per-Pane Classic Windows Folder Tree */}
        {showTreePane && (
          <PaneTree
            paneId={pane.id}
            currentPath={activeTab.path}
            quickItems={quickItems}
            drives={drives}
            pathIcons={pathIcons}
          />
        )}

        {/* Right: File List Area */}
        <div className="pane-list-col">
          {creatingKind && (
            <form
              onSubmit={commitCreate}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "4px 8px",
                background: "#f5f5f5",
                borderBottom: "1px solid var(--border)",
              }}
            >
              <span style={{ fontSize: 11.5 }}>
                {creatingKind === "folder" ? "新規フォルダー:" : "新規ファイル:"}
              </span>
              <input
                autoFocus
                className="file-rename-input"
                style={{ maxWidth: 240 }}
                value={createDraft}
                onChange={(e) => setCreateDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setCreatingKind(null);
                }}
              />
              <button type="submit" className="btn btn-primary" style={{ height: 22, padding: "0 8px" }}>
                作成
              </button>
              <button
                type="button"
                className="btn"
                style={{ height: 22, padding: "0 8px" }}
                onClick={() => setCreatingKind(null)}
              >
                中止
              </button>
            </form>
          )}

          {/* Fixed-width Column Headers: 名前 | サイズ | 項目の種類 | 更新日時 */}
          {viewMode === "details" && (
            <div ref={headerRef} className="details-header">
              <div className="col-hdr-wrap" style={{ width: colWidths.name }}>
                <button
                  type="button"
                  className="col-hdr-btn"
                  onClick={() => setTabSort(pane.id, "name")}
                >
                  <span>名前</span>
                  {renderSortChevron("name")}
                </button>
                <div
                  className="col-resizer"
                  onMouseDown={(e) => startColResize("name", e)}
                />
              </div>

              <div className="col-hdr-wrap" style={{ width: colWidths.size }}>
                <button
                  type="button"
                  className="col-hdr-btn right"
                  onClick={() => setTabSort(pane.id, "size")}
                >
                  {renderSortChevron("size")}
                  <span>サイズ</span>
                </button>
                <div
                  className="col-resizer"
                  onMouseDown={(e) => startColResize("size", e)}
                />
              </div>

              <div className="col-hdr-wrap" style={{ width: colWidths.type }}>
                <button
                  type="button"
                  className="col-hdr-btn"
                  onClick={() => setTabSort(pane.id, "type")}
                >
                  <span>項目の種類</span>
                  {renderSortChevron("type")}
                </button>
                <div
                  className="col-resizer"
                  onMouseDown={(e) => startColResize("type", e)}
                />
              </div>

              <div className="col-hdr-wrap" style={{ width: colWidths.modified }}>
                <button
                  type="button"
                  className="col-hdr-btn"
                  onClick={() => setTabSort(pane.id, "modified")}
                >
                  <span>更新日時</span>
                  {renderSortChevron("modified")}
                </button>
                <div
                  className="col-resizer"
                  onMouseDown={(e) => startColResize("modified", e)}
                />
              </div>
            </div>
          )}

          {/* Scrollable Virtualized File List — Double-click empty area goes UP one level! */}
          <div
            ref={scrollRef}
            tabIndex={0}
            className="filelist-scroll"
            onScroll={(e) => {
              if (headerRef.current) {
                headerRef.current.scrollLeft = e.currentTarget.scrollLeft;
              }
            }}
            onKeyDown={handleKeyDown}
            onClick={(e) => {
              const target = e.target as HTMLElement;
              if (
                target === e.currentTarget ||
                target.dataset.emptySpace === "1"
              ) {
                setSelectedPaths(new Set());
              }
            }}
            onDoubleClick={(e) => {
              const target = e.target as HTMLElement;
              if (
                target === e.currentTarget ||
                target.dataset.emptySpace === "1"
              ) {
                goUpLevel();
              }
            }}
            onContextMenu={(e) => openFileContextMenu(e)}
          >
            {error ? (
              <div className="pane-empty-state" data-empty-space="1">
                <span style={{ color: "var(--danger)" }}>{error}</span>
                {parentPath && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => navigateTab(pane.id, parentPath)}
                  >
                    上のフォルダーへ戻る
                  </button>
                )}
              </div>
            ) : displayedEntries.length === 0 && !loading ? (
              <div className="pane-empty-state" data-empty-space="1">
                <span>
                  {activeTab.filterQuery
                    ? "フィルタ条件に一致する項目はありません。"
                    : "このフォルダーは空です。（余白をダブルクリックで上の階層へ）"}
                </span>
              </div>
            ) : (
              <div
                data-empty-space="1"
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  minWidth:
                    viewMode === "details" ? `${totalColsWidth + 24}px` : "100%",
                  width: "100%",
                  position: "relative",
                }}
              >
                {viewMode === "details"
                  ? rowVirtualizer.getVirtualItems().map((vRow) => {
                      const entry = displayedEntries[vRow.index];
                      const pathKey = normalizePathKey(entry.path);
                      const isSelected = selectedPaths.has(entry.path);
                      const isCut = cutSet.has(pathKey);
                      const isRenaming = renamingPath === entry.path;
                      const isDropFolder = dropFolderPath === entry.path;

                      const typeInfo = entry.isDir
                        ? shellTypes["__dir__"]
                        : shellTypes[entry.extension] ?? shellTypes["__file__"];
                      const iconUrl = typeInfo?.smallIcon;
                      const typeLabel =
                        typeInfo?.typeName ||
                        (entry.isDir
                          ? "ファイル フォルダー"
                          : entry.extension
                          ? `${entry.extension.toUpperCase()} ファイル`
                          : "ファイル");

                      const fsize = entry.isDir
                        ? folderSizes[pathKey]
                        : undefined;
                      const isCalc = entry.isDir && calculatingDirs.has(pathKey);

                      return (
                        <div
                          key={entry.path}
                          className="file-row-track"
                          style={{ transform: `translateY(${vRow.start}px)` }}
                        >
                          <div
                            draggable={!isRenaming}
                            onDragStart={(e) => handleFileDragStart(e, entry)}
                            onDragOver={(e) => {
                              if (
                                entry.isDir &&
                                e.dataTransfer.types.includes(
                                  "application/x-swiftexplorer-files"
                                )
                              ) {
                                e.preventDefault();
                                e.stopPropagation();
                                setDropFolderPath(entry.path);
                              }
                            }}
                            onDragLeave={() => {
                              if (dropFolderPath === entry.path)
                                setDropFolderPath(null);
                            }}
                            onDrop={(e) => {
                              if (entry.isDir) executeFileDrop(e, entry.path);
                            }}
                            className={`file-row-cells${
                              isSelected ? " selected" : ""
                            }${entry.isHidden ? " hidden-file" : ""}${
                              isCut ? " cut-item" : ""
                            }${isDropFolder ? " drop-folder" : ""}`}
                            style={{ width: totalColsWidth }}
                            onClick={(e) => handleRowClick(e, entry, vRow.index)}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              if (!isRenaming) openEntry(entry, false);
                            }}
                            onAuxClick={(e) => {
                              if (e.button === 1 && entry.isDir) {
                                e.preventDefault();
                                openEntry(entry, true);
                              }
                            }}
                            onContextMenu={(e) => openFileContextMenu(e, entry)}
                          >
                            {/* 名前 */}
                            <div
                              className="cell-name"
                              style={{ width: colWidths.name }}
                            >
                              {iconUrl ? (
                                <img
                                  src={iconUrl}
                                  alt=""
                                  className="file-icon-img"
                                  draggable={false}
                                />
                              ) : (
                                <Folder
                                  size={14}
                                  color={entry.isDir ? "#e5a93c" : "#8a8a8a"}
                                  style={{ flexShrink: 0 }}
                                />
                              )}

                              {isRenaming ? (
                                <input
                                  autoFocus
                                  className="file-rename-input"
                                  value={renameDraft}
                                  onClick={(e) => e.stopPropagation()}
                                  onDoubleClick={(e) => e.stopPropagation()}
                                  onChange={(e) => setRenameDraft(e.target.value)}
                                  onBlur={commitRename}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      commitRename();
                                    } else if (e.key === "Escape") {
                                      setRenamingPath(null);
                                    }
                                  }}
                                />
                              ) : (
                                <span
                                  className="file-name-text"
                                  title={entry.name}
                                >
                                  {entry.name}
                                </span>
                              )}

                              {entry.isCloudOnly && (
                                <span
                                  title="オンラインのみ"
                                  style={{ display: "inline-flex" }}
                                >
                                  <Cloud
                                    size={11}
                                    color="#0078d4"
                                    style={{ flexShrink: 0 }}
                                  />
                                </span>
                              )}
                            </div>

                            {/* サイズ */}
                            <div
                              className="cell-size"
                              style={{ width: colWidths.size }}
                              title={
                                entry.isDir && fsize
                                  ? `${formatBytes(
                                      fsize.size
                                    )} (${fsize.fileCount.toLocaleString()} ファイル, ${fsize.dirCount.toLocaleString()} フォルダー)`
                                  : undefined
                              }
                            >
                              {entry.isDir ? (
                                !showFolderSizes ? (
                                  ""
                                ) : fsize ? (
                                  formatBytes(fsize.size)
                                ) : isCalc ? (
                                  <span className="size-calculating">
                                    計算中...
                                  </span>
                                ) : (
                                  ""
                                )
                              ) : (
                                formatBytes(entry.size)
                              )}
                            </div>

                            {/* 項目の種類 */}
                            <div
                              className="cell-type"
                              style={{ width: colWidths.type }}
                              title={typeLabel}
                            >
                              {typeLabel}
                            </div>

                            {/* 更新日時 */}
                            <div
                              className="cell-date"
                              style={{ width: colWidths.modified }}
                            >
                              {formatDate(entry.modifiedMs)}
                            </div>
                          </div>

                          {/* Empty white space right of columns — double-click navigates up! */}
                          <div
                            className="file-row-empty-space"
                            data-empty-space="1"
                          />
                        </div>
                      );
                    })
                  : rowVirtualizer.getVirtualItems().map((vRow) => {
                      const rowStartIdx = vRow.index * gridCols;
                      const slice = displayedEntries.slice(
                        rowStartIdx,
                        rowStartIdx + gridCols
                      );
                      const imgSize = viewMode === "large" ? 48 : 32;
                      return (
                        <div
                          key={vRow.index}
                          className="icon-grid-row"
                          data-empty-space="1"
                          style={{
                            transform: `translateY(${vRow.start}px)`,
                            height: tileRowHeight,
                          }}
                        >
                          {slice.map((entry, offset) => {
                            const idx = rowStartIdx + offset;
                            const pathKey = normalizePathKey(entry.path);
                            const isSelected = selectedPaths.has(entry.path);
                            const isCut = cutSet.has(pathKey);
                            const isDropFolder = dropFolderPath === entry.path;
                            const typeInfo = entry.isDir
                              ? shellTypes["__dir__"]
                              : shellTypes[entry.extension] ??
                                shellTypes["__file__"];
                            const iconUrl =
                              typeInfo?.largeIcon ?? typeInfo?.smallIcon;
                            const fsize = entry.isDir
                              ? folderSizes[pathKey]
                              : undefined;

                            return (
                              <div
                                key={entry.path}
                                draggable
                                onDragStart={(e) => handleFileDragStart(e, entry)}
                                onDragOver={(e) => {
                                  if (
                                    entry.isDir &&
                                    e.dataTransfer.types.includes(
                                      "application/x-swiftexplorer-files"
                                    )
                                  ) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setDropFolderPath(entry.path);
                                  }
                                }}
                                onDragLeave={() => {
                                  if (dropFolderPath === entry.path)
                                    setDropFolderPath(null);
                                }}
                                onDrop={(e) => {
                                  if (entry.isDir) executeFileDrop(e, entry.path);
                                }}
                                className={`icon-tile${
                                  isSelected ? " selected" : ""
                                }${entry.isHidden ? " hidden-file" : ""}${
                                  isCut ? " cut-item" : ""
                                }${isDropFolder ? " drop-folder" : ""}`}
                                style={{ width: tileWidth }}
                                title={entry.name}
                                onClick={(e) => handleRowClick(e, entry, idx)}
                                onDoubleClick={(e) => {
                                  e.stopPropagation();
                                  openEntry(entry, false);
                                }}
                                onAuxClick={(e) => {
                                  if (e.button === 1 && entry.isDir) {
                                    e.preventDefault();
                                    openEntry(entry, true);
                                  }
                                }}
                                onContextMenu={(e) =>
                                  openFileContextMenu(e, entry)
                                }
                              >
                                {iconUrl ? (
                                  <img
                                    src={iconUrl}
                                    alt=""
                                    width={imgSize}
                                    height={imgSize}
                                    draggable={false}
                                  />
                                ) : (
                                  <Folder
                                    size={imgSize}
                                    color={entry.isDir ? "#e5a93c" : "#8a8a8a"}
                                  />
                                )}
                                <span className="icon-tile-label">
                                  {entry.name}
                                </span>
                                {entry.isDir && showFolderSizes && fsize && (
                                  <span className="icon-tile-sub">
                                    {formatBytes(fsize.size)}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
              </div>
            )}
          </div>
        </div>
      </div>

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={ctxMenu.items}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </section>
  );
};
