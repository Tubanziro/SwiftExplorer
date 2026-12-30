import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight, FolderOpen } from "lucide-react";
import { api } from "../api";
import type { DriveInfo, FileEntry, PaneState } from "../types";
import { useExplorerStore, visiblePaneCount } from "../store/explorerStore";
import {
  getParentDir,
  getTabTitle,
  isDownloadsPath,
  isPcPath,
  isThumbnailMediaExt,
  isZipExt,
  isZipVirtualPath,
  joinPath,
  matchesShortcutCombo,
  normalizePathKey,
  parseZipVirtualPath,
  toZipVirtualRoot,
  ZIP_READ_ONLY_MESSAGE,
} from "../utils";
import {
  cursorAt,
  pathsBetween,
  resolveCursor,
  type ListCursor,
} from "../utils/listCursor";
import { useWindowDrag } from "../utils/useWindowDrag";
import { TabBar } from "./TabBar";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { PcDriveView } from "./pane/PcDriveView";
import { FileDetailsRow } from "./pane/FileDetailsRow";
import { FileGridTile } from "./pane/FileGridTile";
import {
  getGridColumns,
  getTileRowHeight,
  getTileWidth,
  pathsInRect,
} from "./pane/gridMetrics";
import { PaneBanners } from "./pane/PaneBanners";
import { usePaneDirectory } from "./pane/usePaneDirectory";
import { usePaneViewModel } from "./pane/usePaneViewModel";
import {
  buildDriveContextMenuItems,
  buildFileContextMenuItems,
} from "./pane/buildPaneContextMenu";

interface ExplorerPaneProps {
  pane: PaneState;
  isActive: boolean;
}

interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface SavedPathView {
  scrollTop: number;
  selectedPath?: string;
}

export const ExplorerPane: React.FC<ExplorerPaneProps> = ({
  pane,
  isActive,
}) => {
  const showHidden = useExplorerStore((s) => s.showHidden);
  const showFolderSizes = useExplorerStore((s) => s.showFolderSizes);
  const showSizeBars = useExplorerStore((s) => s.showSizeBars);
  const showShellOverlays = useExplorerStore((s) => s.showShellOverlays);
  const listDensity = useExplorerStore((s) => s.listDensity);
  const layout = useExplorerStore((s) => s.layout);
  const colWidths = useExplorerStore((s) => s.colWidths);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const clipboard = useExplorerStore((s) => s.clipboard);
  const shellTypes = useExplorerStore((s) => s.shellTypes);
  const drives = useExplorerStore((s) => s.drives);
  const largePathIcons = useExplorerStore((s) => s.largePathIcons);
  const downloadsPath = useExplorerStore((s) => s.downloadsPath);
  const pendingCommand = useExplorerStore((s) =>
    s.pendingCommand?.paneId === pane.id ? s.pendingCommand : null
  );
  const refreshCounter = useExplorerStore(
    (s) => s.refreshCounters[pane.id] ?? 0
  );

  const setActivePane = useExplorerStore((s) => s.setActivePane);
  const setColWidths = useExplorerStore((s) => s.setColWidths);
  const setPaneSelection = useExplorerStore((s) => s.setPaneSelection);
  const setPaneSelectionDetail = useExplorerStore((s) => s.setPaneSelectionDetail);
  const setPaneStatus = useExplorerStore((s) => s.setPaneStatus);
  const navigateTab = useExplorerStore((s) => s.navigateTab);
  const openTab = useExplorerStore((s) => s.openTab);
  const goBack = useExplorerStore((s) => s.goBack);
  const goForward = useExplorerStore((s) => s.goForward);
  const setTabSort = useExplorerStore((s) => s.setTabSort);
  const setTabRecursiveSearch = useExplorerStore((s) => s.setTabRecursiveSearch);
  const setTabFilter = useExplorerStore((s) => s.setTabFilter);
  const setClipboard = useExplorerStore((s) => s.setClipboard);
  const copyOrCutToClipboard = useExplorerStore((s) => s.copyOrCutToClipboard);
  const executeTransfer = useExplorerStore((s) => s.executeTransfer);
  const triggerPaneRefresh = useExplorerStore((s) => s.triggerPaneRefresh);
  const consumePaneCommand = useExplorerStore((s) => s.consumePaneCommand);
  const refreshDrives = useExplorerStore((s) => s.refreshDrives);
  const recordOperation = useExplorerStore((s) => s.recordOperation);
  const openQuickPreview = useExplorerStore((s) => s.openQuickPreview);
  const setBatchRenameEntries = useExplorerStore((s) => s.setBatchRenameEntries);
  const setZipViewerPath = useExplorerStore((s) => s.setZipViewerPath);
  const setInternalDrag = useExplorerStore((s) => s.setInternalDrag);
  const pushToast = useExplorerStore((s) => s.pushToast);

  const activeTab = useMemo(
    () => pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0],
    [pane.tabs, pane.activeTabId]
  );

  const isPcView = isPcPath(activeTab.path);
  const zipVirtual = useMemo(
    () => parseZipVirtualPath(activeTab.path),
    [activeTab.path]
  );
  const isZipView = zipVirtual !== null;
  const isDownloads = isDownloadsPath(activeTab.path, downloadsPath);
  const isRecursiveSearchActive =
    !isPcView &&
    !isZipView &&
    Boolean(activeTab.recursiveSearch) &&
    activeTab.filterQuery.trim().length > 0;
  const groupMode = activeTab.groupBy ?? "auto";
  const shouldGroupByDate =
    !isPcView &&
    !isZipView &&
    !isRecursiveSearchActive &&
    (groupMode === "date" || (groupMode === "auto" && isDownloads));

  // Date groups start with the newest item, unless the user chose another order
  const isImplicitDateSort =
    shouldGroupByDate &&
    !activeTab.sortExplicit &&
    activeTab.sortField === "name" &&
    activeTab.sortDir === "asc";
  const sortField = isImplicitDateSort ? "modified" : activeTab.sortField;
  const sortDir = isImplicitDateSort ? "desc" : activeTab.sortDir;

  const viewMode = activeTab.viewMode;
  const overlayIsLarge = viewMode !== "details";

  const [selectedDrivePath, setSelectedDrivePath] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  // Where the arrow keys continue from, and the fixed end of a Shift selection
  const focusCursorRef = useRef<ListCursor | null>(null);
  const anchorCursorRef = useRef<ListCursor | null>(null);

  const [renamingPath, setRenamingPathState] = useState<string | null>(null);
  // Enter and Escape remove the input, which then loses the focus: by that time nothing may be
  // left to commit
  const renamingPathRef = useRef<string | null>(null);
  const setRenamingPath = useCallback((path: string | null) => {
    renamingPathRef.current = path;
    setRenamingPathState(path);
  }, []);
  const [renameDraft, setRenameDraft] = useState("");
  const [creatingKind, setCreatingKind] = useState<"folder" | "file" | null>(null);
  const [createDraft, setCreateDraft] = useState("");
  const [containerWidth, setContainerWidth] = useState(500);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  // The list is unmounted while the drives are shown, so its element changes over time
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const attachScroll = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
    setScrollEl(el);
  }, []);
  const beginWindowDrag = useWindowDrag();
  const stopMarqueeRef = useRef<(() => void) | null>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const handledCmdSeqRef = useRef<number>(0);
  const suppressNextEmptyClickRef = useRef<boolean>(false);
  const typeAheadBufRef = useRef<string>("");
  const typeAheadTimerRef = useRef<number | null>(null);

  // Per-path scroll position & selection restoration across Back / Forward / Up navigation
  const savedViewsRef = useRef<Map<string, SavedPathView>>(new Map());
  const prevPathRef = useRef<string>(activeTab.path);
  const pendingRestorePathRef = useRef<string | null>(null);
  const selectedPathsRef = useRef<Set<string>>(selectedPaths);
  selectedPathsRef.current = selectedPaths;

  const {
    entries,
    isLoaded,
    parentPath,
    loading,
    error,
    searchResults,
    searchScanning,
    setSearchScanning,
    searchScannedDirs,
    searchTruncated,
    folderSizes,
    calculatingDirs,
    itemOverlays,
    requestVisibleOverlays,
  } = usePaneDirectory({
    paneId: pane.id,
    activeGroupId,
    activePath: activeTab.path,
    filterQuery: activeTab.filterQuery,
    showHidden,
    showFolderSizes,
    showShellOverlays,
    refreshCounter,
    isPcView,
    isZipView,
    isRecursiveSearchActive,
    overlayIsLarge,
  });

  const {
    displayedEntries,
    filteredDrives,
    orderedEntries,
    virtualRows,
    selectedBytes,
    maxItemSize,
  } = usePaneViewModel({
    entries,
    searchResults,
    isPcView,
    isRecursiveSearchActive,
    filterQuery: activeTab.filterQuery,
    sortField,
    sortDir,
    shouldGroupByDate,
    collapsedGroups,
    viewMode,
    containerWidth,
    folderSizes,
    showFolderSizes,
    shellTypes,
    selectedPaths,
    drives,
  });

  useEffect(() => {
    if (!scrollEl) return;
    const ro = new ResizeObserver((items) => {
      for (const item of items) {
        setContainerWidth(Math.max(200, item.contentRect.width));
      }
    });
    ro.observe(scrollEl);
    return () => ro.disconnect();
  }, [scrollEl]);

  useEffect(() => () => stopMarqueeRef.current?.(), []);

  // Forget selected items that are gone or filtered out: commands must only affect what is shown
  useEffect(() => {
    setSelectedPaths((prev) => {
      if (prev.size === 0) return prev;
      const shown = displayedEntries.filter((e) => prev.has(e.path));
      return shown.length === prev.size ? prev : new Set(shown.map((e) => e.path));
    });
  }, [displayedEntries]);

  useEffect(() => {
    setPaneSelection(pane.id, Array.from(selectedPaths));
  }, [pane.id, selectedPaths, setPaneSelection]);

  // Save outgoing scroll/selection & schedule restoration when switching paths
  useEffect(() => {
    const prevPath = prevPathRef.current;
    if (prevPath !== activeTab.path) {
      const prevKey = normalizePathKey(prevPath);
      const firstSelected = selectedPathsRef.current.values().next().value as
        | string
        | undefined;
      savedViewsRef.current.set(prevKey, {
        scrollTop: scrollRef.current?.scrollTop ?? 0,
        selectedPath: firstSelected,
      });
      if (savedViewsRef.current.size > 120) {
        const oldest = savedViewsRef.current.keys().next().value;
        if (oldest) savedViewsRef.current.delete(oldest);
      }

      // If we navigated directly up to the parent of `prevPath`, highlight the child we just came from!
      const prevParent = getParentDir(prevPath);
      if (
        prevParent &&
        normalizePathKey(prevParent) === normalizePathKey(activeTab.path)
      ) {
        const existing = savedViewsRef.current.get(normalizePathKey(activeTab.path));
        savedViewsRef.current.set(normalizePathKey(activeTab.path), {
          scrollTop: existing?.scrollTop ?? 0,
          selectedPath: prevPath,
        });
      }
      prevPathRef.current = activeTab.path;
      pendingRestorePathRef.current = normalizePathKey(activeTab.path);
    }

    setRenamingPath(null);
    setSelectedPaths(new Set());
    setSelectedDrivePath(null);
    // A name typed for one folder must not end up in the next
    setCreatingKind(null);
    focusCursorRef.current = null;
    anchorCursorRef.current = null;
    setCollapsedGroups({});
  }, [activeTab.path, activeTab.id, activeGroupId, setRenamingPath]);

  useEffect(() => {
    const selectedEntries = displayedEntries.filter((e) =>
      selectedPaths.has(e.path)
    );
    setPaneSelectionDetail(pane.id, {
      entries: selectedEntries,
      folderSizes,
    });
  }, [pane.id, displayedEntries, selectedPaths, folderSizes, setPaneSelectionDetail]);

  useEffect(() => {
    if (isPcView) {
      setPaneStatus(pane.id, {
        totalItems: filteredDrives.length,
        filteredTotal: drives.length,
        selectedCount: selectedDrivePath ? 1 : 0,
        selectedBytes: 0,
        calculatingCount: 0,
        parentPath: null,
      });
      return;
    }
    setPaneStatus(pane.id, {
      totalItems: displayedEntries.length,
      filteredTotal: isRecursiveSearchActive
        ? displayedEntries.length
        : entries.length,
      selectedCount: selectedPaths.size,
      selectedBytes,
      calculatingCount: calculatingDirs.size,
      parentPath,
    });
  }, [
    pane.id,
    isPcView,
    isRecursiveSearchActive,
    filteredDrives.length,
    drives.length,
    selectedDrivePath,
    displayedEntries.length,
    entries.length,
    selectedPaths.size,
    selectedBytes,
    calculatingDirs.size,
    parentPath,
    setPaneStatus,
  ]);

  const rowHeight = listDensity === "compact" ? 22 : 26;
  const tileWidth = getTileWidth(viewMode);
  const tileRowHeight = getTileRowHeight(
    viewMode,
    showFolderSizes && displayedEntries.some((e) => e.isDir)
  );
  const gridCols = getGridColumns(containerWidth, viewMode);
  // Group headers are taller than rows; where they sit decides the position of everything else
  const groupRowSig = useMemo(
    () =>
      shouldGroupByDate
        ? virtualRows.map((r, i) => (r.kind === "group" ? i : "")).filter(String).join()
        : "",
    [virtualRows, shouldGroupByDate]
  );

  const rowVirtualizer = useVirtualizer({
    count: virtualRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const item = virtualRows[index];
      if (!item) return rowHeight;
      if (item.kind === "group") return 34;
      if (item.kind === "grid") return tileRowHeight;
      return rowHeight;
    },
    overscan: 14,
  });

  useLayoutEffect(() => {
    rowVirtualizer.measure();
  }, [viewMode, tileRowHeight, rowHeight, groupRowSig, rowVirtualizer]);

  const scrollToEntryIndex = useCallback(
    (entryIdx: number) => {
      const vIdx = virtualRows.findIndex((r) =>
        r.kind === "detail"
          ? r.entryIndex === entryIdx
          : r.kind === "grid"
          ? r.entries.some((x) => x.entryIndex === entryIdx)
          : false
      );
      if (vIdx >= 0) {
        rowVirtualizer.scrollToIndex(vIdx, { align: "auto" });
      }
    },
    [virtualRows, rowVirtualizer]
  );

  // Restore saved scroll position & focused item once directory entries finish loading
  useEffect(() => {
    // Until then `orderedEntries` still are those of the previous folder
    if (loading || !isLoaded || isPcView) return;
    const curKey = normalizePathKey(activeTab.path);
    if (pendingRestorePathRef.current !== curKey) return;
    pendingRestorePathRef.current = null;

    const saved = savedViewsRef.current.get(curKey);
    if (!saved) {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      return;
    }

    let restoredIdx = -1;
    if (saved.selectedPath) {
      const targetKey = normalizePathKey(saved.selectedPath);
      restoredIdx = orderedEntries.findIndex(
        (e) => normalizePathKey(e.path) === targetKey
      );
    }

    if (restoredIdx >= 0) {
      const match = orderedEntries[restoredIdx];
      setSelectedPaths(new Set([match.path]));
      const cursor = cursorAt(orderedEntries, restoredIdx);
      focusCursorRef.current = cursor;
      anchorCursorRef.current = cursor;
      requestAnimationFrame(() => {
        if (saved.scrollTop > 0 && scrollRef.current) {
          scrollRef.current.scrollTop = saved.scrollTop;
        }
        scrollToEntryIndex(restoredIdx);
      });
    } else if (scrollRef.current) {
      requestAnimationFrame(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollTop = saved.scrollTop;
        }
      });
    }
  }, [loading, isLoaded, isPcView, activeTab.path, orderedEntries, scrollToEntryIndex]);

  const thumbSize = viewMode === "large" ? 144 : viewMode === "medium" ? 96 : 48;
  const visibleVirtualItems = rowVirtualizer.getVirtualItems();
  const visibleThumbSig = visibleVirtualItems.map((v) => v.index).join(",");

  useEffect(() => {
    const { startIndex, endIndex } = rowVirtualizer.range ?? {
      startIndex: 0,
      endIndex: Infinity,
    };
    const indices = visibleVirtualItems.map((v) => v.index);
    const onScreen = (i: number) => i >= startIndex && i <= endIndex;
    requestVisibleOverlays(
      [...indices.filter(onScreen), ...indices.filter((i) => !onScreen(i))],
      virtualRows
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleThumbSig, virtualRows, overlayIsLarge, showShellOverlays, isPcView, isZipView, refreshCounter]);

  const openEntry = useCallback(
    async (entry: FileEntry, newTab = false) => {
      if (entry.isDir) {
        if (newTab) openTab(pane.id, entry.path, { activate: true });
        else navigateTab(pane.id, entry.path);
      } else if (!isZipVirtualPath(entry.path) && isZipExt(entry.extension)) {
        const virtualRoot = toZipVirtualRoot(entry.path);
        if (newTab) openTab(pane.id, virtualRoot, { activate: true });
        else navigateTab(pane.id, virtualRoot);
      } else if (isZipVirtualPath(entry.path)) {
        try {
          const tempFiles = await api.extractZipItemsToTemp([entry.path]);
          if (tempFiles[0]) {
            await api.openPath(tempFiles[0]);
          }
        } catch (err) {
          pushToast(`ZIP 内ファイルを開けません: ${String(err)}`, "error");
        }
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

  const handleRowClick = useCallback(
    (e: React.MouseEvent, entry: FileEntry, index: number) => {
      setActivePane(pane.id);
      const cursor = cursorAt(orderedEntries, index);
      const anchor = resolveCursor(orderedEntries, anchorCursorRef.current);
      focusCursorRef.current = cursor;
      if (e.shiftKey && anchor >= 0) {
        const range = pathsBetween(orderedEntries, anchor, index);
        const keep = e.ctrlKey;
        setSelectedPaths((prev) => new Set(keep ? [...prev, ...range] : range));
      } else if (e.ctrlKey) {
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          if (next.has(entry.path)) next.delete(entry.path);
          else next.add(entry.path);
          return next;
        });
        anchorCursorRef.current = cursor;
      } else {
        setSelectedPaths(new Set([entry.path]));
        anchorCursorRef.current = cursor;
      }
    },
    [pane.id, setActivePane, orderedEntries]
  );

  const handleRowDoubleClick = useCallback(
    (entry: FileEntry) => {
      void openEntry(entry, false);
    },
    [openEntry]
  );

  const handleRowMiddleClick = useCallback(
    (entry: FileEntry) => {
      void openEntry(entry, true);
    },
    [openEntry]
  );

  // Includes items in collapsed date groups
  const getSelectedEntries = useCallback(
    (): FileEntry[] => displayedEntries.filter((e) => selectedPaths.has(e.path)),
    [displayedEntries, selectedPaths]
  );

  const getSelectedList = useCallback(
    (): string[] => getSelectedEntries().map((e) => e.path),
    [getSelectedEntries]
  );

  const doCopyOrCut = useCallback(
    (mode: "copy" | "cut") => {
      const list = getSelectedList();
      if (list.length === 0) return;
      void copyOrCutToClipboard(list, mode);
    },
    [getSelectedList, copyOrCutToClipboard]
  );

  const doPaste = useCallback(async () => {
    if (isPcPath(activeTab.path)) return;
    let clip = useExplorerStore.getState().clipboard;
    try {
      const nativeClip = await api.getClipboardFiles();
      if (nativeClip && nativeClip.paths.length > 0) {
        clip = nativeClip;
      }
    } catch {
      // use in-app clipboard fallback
    }
    if (!clip || clip.paths.length === 0) return;
    const isMove = clip.mode === "cut";
    const ok = await executeTransfer(clip.paths, activeTab.path, isMove);
    if (ok && isMove) {
      // The transfer may have taken minutes: leave whatever was copied or cut since then
      const pasted = clip.paths.join("|");
      if (useExplorerStore.getState().clipboard?.paths.join("|") === pasted) {
        setClipboard(null);
      }
      const current = await api.getClipboardFiles().catch(() => null);
      if (current?.mode === "cut" && current.paths.join("|") === pasted) {
        api.clearClipboardIfCut().catch(() => {});
      }
    }
  }, [activeTab.path, executeTransfer, setClipboard]);

  const doSendToOtherPane = useCallback(
    async (isMove: boolean, items?: FileEntry[]) => {
      const list = items?.map((e) => e.path) ?? getSelectedList();
      if (list.length === 0) {
        pushToast("項目を選択してください", "info");
        return;
      }
      const activeGrp = useExplorerStore.getState().getActiveGroup();
      const visible = activeGrp.panes.slice(0, visiblePaneCount(layout));
      const other = visible.find((p) => p.id !== pane.id);
      if (!other) {
        pushToast("2画面以上を表示すると反対ペインへ送れます", "info");
        return;
      }
      const destTab =
        other.tabs.find((t) => t.id === other.activeTabId) ?? other.tabs[0];
      if (!destTab || isPcPath(destTab.path)) {
        pushToast("反対側ペインはフォルダーを開いている必要があります", "info");
        return;
      }
      await executeTransfer(list, destTab.path, isMove);
    },
    [getSelectedList, layout, pane.id, executeTransfer, pushToast]
  );

  const doExtractZip = useCallback(
    async (entry?: FileEntry) => {
      const target =
        entry ?? getSelectedEntries().find((e) => !e.isDir && isZipExt(e.extension));
      if (!target) {
        pushToast("展開する ZIP ファイルを選択してください", "info");
        return;
      }
      const parent = getParentDir(target.path) ?? activeTab.path;
      const stem = target.name.replace(/\.zip$/i, "");
      const destDir = joinPath(parent, stem);
      try {
        const res = await api.extractZip(target.path, destDir, true);
        pushToast(res.message, "success");
        triggerPaneRefresh();
      } catch (err) {
        pushToast(String(err), "error");
      }
    },
    [getSelectedEntries, activeTab.path, pushToast, triggerPaneRefresh]
  );

  const doDelete = useCallback(
    async (permanent: boolean, items?: FileEntry[]) => {
      const list = items?.map((e) => e.path) ?? getSelectedList();
      if (list.length === 0) return;
      if (isZipView) {
        pushToast(ZIP_READ_ONLY_MESSAGE, "info");
        return;
      }
      if (permanent) {
        const ok = window.confirm(
          `${list.length} 件を完全に削除しますか？この操作は元に戻せません。`
        );
        if (!ok) return;
      }
      try {
        const res = await api.deleteItems(list, permanent);
        if (!permanent && res.affected.length > 0) {
          const firstName = getTabTitle(res.affected[0]);
          recordOperation({
            kind: "delete_trash",
            label:
              res.affected.length === 1
                ? `ゴミ箱へ移動: ${firstName}`
                : `${res.affected.length} 件をゴミ箱へ移動`,
            detail: activeTab.path,
            paths: res.affected,
          });
        }
        setSelectedPaths(new Set());
        pushToast(res.message, "success");
        triggerPaneRefresh();
        void refreshDrives();
      } catch (err) {
        pushToast(String(err), "error");
      }
    },
    [
      isZipView,
      getSelectedList,
      activeTab.path,
      recordOperation,
      pushToast,
      triggerPaneRefresh,
      refreshDrives,
    ]
  );

  const startBatchRename = useCallback(
    (items: FileEntry[]) => {
      if (items.length === 0) {
        pushToast("一括リネームする項目を選択してください", "info");
      } else if (isZipView) {
        pushToast(ZIP_READ_ONLY_MESSAGE, "info");
      } else {
        setBatchRenameEntries(items);
      }
    },
    [isZipView, setBatchRenameEntries, pushToast]
  );

  const startCreate = useCallback(
    (kind: "folder" | "file") => {
      if (isPcView || isZipView) {
        pushToast(
          isPcView
            ? "ドライブを開いてから作成してください"
            : ZIP_READ_ONLY_MESSAGE,
          "info"
        );
        return;
      }
      setCreatingKind(kind);
      setCreateDraft(
        kind === "folder" ? "新しいフォルダー" : "新しいテキスト ドキュメント.txt"
      );
    },
    [isPcView, isZipView, pushToast]
  );

  const startRename = useCallback(
    (entry?: FileEntry) => {
      if (!entry && selectedPaths.size > 1) {
        startBatchRename(getSelectedEntries());
        return;
      }
      const target =
        entry ?? orderedEntries.find((e) => selectedPaths.has(e.path));
      if (!target) return;
      if (isZipView) {
        pushToast(ZIP_READ_ONLY_MESSAGE, "info");
        return;
      }
      setRenamingPath(target.path);
      setRenameDraft(target.name);
    },
    [
      orderedEntries,
      selectedPaths,
      isZipView,
      getSelectedEntries,
      startBatchRename,
      setRenamingPath,
      pushToast,
    ]
  );

  const triggerQuickPreview = useCallback(
    (entry?: FileEntry) => {
      const isTarget = (e: FileEntry) =>
        entry ? e.path === entry.path : selectedPaths.has(e.path);
      const shownIdx = orderedEntries.findIndex(isTarget);
      if (shownIdx >= 0) {
        openQuickPreview(orderedEntries, shownIdx);
        return;
      }
      // Nothing selected, or it sits in a collapsed date group
      const idx = displayedEntries.findIndex(isTarget);
      if (idx >= 0) openQuickPreview(displayedEntries, idx);
      else if (orderedEntries.length > 0) openQuickPreview(orderedEntries, 0);
    },
    [orderedEntries, displayedEntries, selectedPaths, openQuickPreview]
  );

  const runShellAction = useCallback(
    (path: string, action: (path: string) => Promise<void>) => {
      if (isPcPath(path) || isZipVirtualPath(path)) {
        pushToast("この場所では使用できません", "info");
        return;
      }
      action(path).catch((err) => pushToast(String(err), "error"));
    },
    [pushToast]
  );

  useEffect(() => {
    if (!pendingCommand || pendingCommand.paneId !== pane.id) return;
    if (pendingCommand.seq === handledCmdSeqRef.current) return;
    handledCmdSeqRef.current = pendingCommand.seq;
    consumePaneCommand(pendingCommand.seq);

    switch (pendingCommand.type) {
      case "newFolder":
        startCreate("folder");
        break;
      case "newFile":
        startCreate("file");
        break;
      case "copy":
        doCopyOrCut("copy");
        break;
      case "cut":
        doCopyOrCut("cut");
        break;
      case "paste":
        void doPaste();
        break;
      case "rename":
        startRename();
        break;
      case "batchRename":
        startBatchRename(getSelectedEntries());
        break;
      case "delete":
        void doDelete(false);
        break;
      case "deletePermanent":
        void doDelete(true);
        break;
      case "selectAll":
        setSelectedPaths(new Set(orderedEntries.map((i) => i.path)));
        break;
      case "openSelected": {
        const first = orderedEntries.find((e) => selectedPaths.has(e.path));
        if (first) void openEntry(first, false);
        break;
      }
      case "quickPreview":
        triggerQuickPreview();
        break;
      case "sendToOtherPaneCopy":
        void doSendToOtherPane(false);
        break;
      case "sendToOtherPaneMove":
        void doSendToOtherPane(true);
        break;
      case "extractZip":
        void doExtractZip();
        break;
      case "viewZip": {
        const z = getSelectedEntries().find((e) => !e.isDir && isZipExt(e.extension));
        if (z) setZipViewerPath(z.path);
        else pushToast("ZIP ファイルを選択してください", "info");
        break;
      }
      case "openExplorer": {
        const first = getSelectedList()[0] ?? selectedDrivePath ?? activeTab.path;
        runShellAction(first, api.openInWindowsExplorer);
        break;
      }
      case "openTerminal":
        runShellAction(selectedDrivePath ?? activeTab.path, api.openTerminal);
        break;
      case "properties": {
        const first = getSelectedList()[0] ?? selectedDrivePath ?? activeTab.path;
        runShellAction(first, api.showProperties);
        break;
      }
    }
  }, [
    pendingCommand,
    consumePaneCommand,
    pane.id,
    activeTab.path,
    orderedEntries,
    selectedPaths,
    selectedDrivePath,
    runShellAction,
    startCreate,
    startBatchRename,
    doCopyOrCut,
    doPaste,
    startRename,
    doDelete,
    openEntry,
    getSelectedList,
    getSelectedEntries,
    triggerQuickPreview,
    doSendToOtherPane,
    doExtractZip,
    setZipViewerPath,
    pushToast,
  ]);

  const commitRename = useCallback(async () => {
    const oldPath = renamingPathRef.current;
    if (!oldPath) return;
    const oldName = getTabTitle(oldPath);
    const newName = renameDraft.trim();
    setRenamingPath(null);
    if (!newName || newName === oldName) return;
    try {
      const res = await api.renameItem(oldPath, newName);
      if (res.pairs && res.pairs.length > 0) {
        recordOperation({
          kind: "rename",
          label: `名前変更: ${oldName} → ${newName}`,
          detail: activeTab.path,
          pairs: res.pairs,
          paths: res.affected,
        });
      }
      pushToast(res.message, "success");
      triggerPaneRefresh();
    } catch (err) {
      pushToast(String(err), "error");
    }
  }, [
    setRenamingPath,
    renameDraft,
    activeTab.path,
    recordOperation,
    pushToast,
    triggerPaneRefresh,
  ]);

  const handleCommitRename = useCallback(() => {
    void commitRename();
  }, [commitRename]);

  const handleCancelRename = useCallback(() => {
    setRenamingPath(null);
  }, [setRenamingPath]);

  const commitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!creatingKind || isPcPath(activeTab.path)) return;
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
      if (res.affected.length > 0) {
        recordOperation({
          kind: kind === "folder" ? "create_folder" : "create_file",
          label:
            kind === "folder"
              ? `フォルダー作成: ${name}`
              : `ファイル作成: ${name}`,
          detail: activeTab.path,
          paths: res.affected,
          parentDir: activeTab.path,
          itemName: name,
        });
      }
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
    beginWindowDrag((ev) => {
      const cur = useExplorerStore.getState().colWidths;
      setColWidths({
        ...cur,
        [col]: Math.max(minW, Math.min(600, startW + ev.clientX - startX)),
      });
    });
  };

  const handleFilePointerDragStart = useCallback(
    (e: React.PointerEvent, entry: FileEntry) => {
      if (e.button !== 0 || renamingPath) return;
      const paths = selectedPaths.has(entry.path)
        ? Array.from(selectedPaths)
        : [entry.path];
      const dirs = orderedEntries
        .filter((item) => item.isDir && paths.includes(item.path))
        .map((item) => item.path);
      setInternalDrag({
        kind: "files",
        paths,
        dirs,
        fromDir: activeTab.path,
        startX: e.clientX,
        startY: e.clientY,
        curX: e.clientX,
        curY: e.clientY,
        isCopy: e.ctrlKey,
        active: false,
        pointerId: e.pointerId,
      });
    },
    [renamingPath, selectedPaths, orderedEntries, activeTab.path, setInternalDrag]
  );

  const totalColsWidth =
    colWidths.name + colWidths.size + colWidths.type + colWidths.modified;
  const marqueeLayoutRef = useRef({ virtualRows, viewMode, detailsWidth: totalColsWidth });
  marqueeLayoutRef.current = { virtualRows, viewMode, detailsWidth: totalColsWidth };

  const handleMarqueePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    const isEmpty =
      target === e.currentTarget || target.dataset.emptySpace === "1";
    if (!isEmpty) return;

    const scroller = scrollRef.current;
    if (!scroller) return;
    setActivePane(pane.id);

    stopMarqueeRef.current?.();
    const toContent = (clientX: number, clientY: number) => {
      const r = scroller.getBoundingClientRect();
      return {
        x: clientX - r.left + scroller.scrollLeft,
        y: clientY - r.top + scroller.scrollTop,
      };
    };
    const start = toContent(e.clientX, e.clientY);
    const last = { x: e.clientX, y: e.clientY };
    const baseSelection = e.ctrlKey ? Array.from(selectedPaths) : [];
    let engaged = false;

    const update = () => {
      const cur = toContent(last.x, last.y);
      if (!engaged && Math.hypot(cur.x - start.x, cur.y - start.y) < 6) return;
      engaged = true;
      suppressNextEmptyClickRef.current = true;
      const rect = {
        left: Math.min(start.x, cur.x),
        top: Math.min(start.y, cur.y),
        right: Math.max(start.x, cur.x),
        bottom: Math.max(start.y, cur.y),
      };
      setMarquee({
        left: rect.left,
        top: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
      });
      const { virtualRows: rows, detailsWidth, viewMode: mode } = marqueeLayoutRef.current;
      setSelectedPaths(
        new Set([
          ...baseSelection,
          ...pathsInRect(rows, rowVirtualizer.measurementsCache, rect, mode, detailsWidth),
        ])
      );
    };

    const onMove = (ev: PointerEvent) => {
      if ((ev.buttons & 1) === 0) {
        stop();
        return;
      }
      last.x = ev.clientX;
      last.y = ev.clientY;
      update();
    };
    // The wheel moves the content under a resting pointer
    const onScroll = () => {
      if (engaged) update();
    };

    const stop = () => {
      stopMarqueeRef.current = null;
      setMarquee(null);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", stop, true);
      window.removeEventListener("pointercancel", stop, true);
      scroller.removeEventListener("scroll", onScroll);
      if (engaged) {
        setTimeout(() => {
          suppressNextEmptyClickRef.current = false;
        }, 60);
      }
    };

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", stop, true);
    window.addEventListener("pointercancel", stop, true);
    scroller.addEventListener("scroll", onScroll);
    stopMarqueeRef.current = stop;
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (renamingPath || creatingKind) return;
    const targetTag = (e.target as HTMLElement).tagName;
    if (targetTag === "INPUT") return;
    // A focused button (e.g. a date group header) handles these itself
    if (targetTag === "BUTTON" && (e.key === "Enter" || e.key === " ")) return;

    const selectSingle = (idx: number) => {
      const cursor = cursorAt(orderedEntries, idx);
      if (!cursor) return;
      setSelectedPaths(new Set([cursor.path]));
      focusCursorRef.current = cursor;
      anchorCursorRef.current = cursor;
      scrollToEntryIndex(idx);
    };
    const extendSelection = (idx: number, fallbackAnchor: number) => {
      const known = resolveCursor(orderedEntries, anchorCursorRef.current);
      const anchor = known >= 0 ? known : fallbackAnchor;
      setSelectedPaths(new Set(pathsBetween(orderedEntries, anchor, idx)));
      anchorCursorRef.current = cursorAt(orderedEntries, anchor);
      focusCursorRef.current = cursorAt(orderedEntries, idx);
      scrollToEntryIndex(idx);
    };

    const st = useExplorerStore.getState();

    if (matchesShortcutCombo(e, st.getShortcut("quickPreview"))) {
      e.preventDefault();
      triggerQuickPreview();
    } else if (e.key === "Enter") {
      const first = orderedEntries.find((item) => selectedPaths.has(item.path));
      if (first) void openEntry(first, e.ctrlKey);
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
    } else if (matchesShortcutCombo(e, st.getShortcut("sendCopyOtherPane"))) {
      e.preventDefault();
      void doSendToOtherPane(false);
    } else if (matchesShortcutCombo(e, st.getShortcut("sendMoveOtherPane"))) {
      e.preventDefault();
      void doSendToOtherPane(true);
    } else if (e.key === "F2") {
      e.preventDefault();
      startRename();
    } else if (e.key === "F5") {
      e.preventDefault();
      api.invalidateOverlays([activeTab.path]).catch(() => {});
      triggerPaneRefresh(pane.id);
      void refreshDrives();
    } else if (e.key === "Delete") {
      e.preventDefault();
      void doDelete(e.shiftKey);
    } else if (e.ctrlKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      doCopyOrCut("copy");
    } else if (e.ctrlKey && e.key.toLowerCase() === "x") {
      e.preventDefault();
      doCopyOrCut("cut");
    } else if (e.ctrlKey && e.key.toLowerCase() === "v") {
      e.preventDefault();
      void doPaste();
    } else if (e.ctrlKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelectedPaths(new Set(orderedEntries.map((i) => i.path)));
    } else if (e.ctrlKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      document.getElementById("global-filter-input")?.focus();
    } else if (e.key === "Escape") {
      setSelectedPaths(new Set());
    } else if (e.key === "Home" || e.key === "End") {
      if (orderedEntries.length === 0) return;
      e.preventDefault();
      const idx = e.key === "Home" ? 0 : orderedEntries.length - 1;
      if (e.shiftKey) extendSelection(idx, 0);
      else selectSingle(idx);
    } else if (
      e.key === "ArrowDown" ||
      e.key === "ArrowUp" ||
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight"
    ) {
      e.preventDefault();
      if (orderedEntries.length === 0) return;
      let delta = 0;
      if (viewMode === "details") {
        if (e.key === "ArrowDown") delta = 1;
        else if (e.key === "ArrowUp") delta = -1;
        else return;
      } else {
        if (e.key === "ArrowDown") delta = gridCols;
        else if (e.key === "ArrowUp") delta = -gridCols;
        else if (e.key === "ArrowRight") delta = 1;
        else if (e.key === "ArrowLeft") delta = -1;
      }

      const focused = resolveCursor(orderedEntries, focusCursorRef.current);
      if (focused < 0) {
        // Nothing focused yet: start with the first item instead of skipping it
        selectSingle(0);
        return;
      }
      const nextIdx = Math.max(
        0,
        Math.min(orderedEntries.length - 1, focused + delta)
      );
      if (e.shiftKey) extendSelection(nextIdx, focused);
      else selectSingle(nextIdx);
    } else if (
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      e.key.length === 1 &&
      orderedEntries.length > 0
    ) {
      const nextBuf = (typeAheadBufRef.current + e.key).toLowerCase();
      typeAheadBufRef.current = nextBuf;
      if (typeAheadTimerRef.current !== null) {
        clearTimeout(typeAheadTimerRef.current);
      }
      typeAheadTimerRef.current = window.setTimeout(() => {
        typeAheadBufRef.current = "";
      }, 700);

      const focused = resolveCursor(orderedEntries, focusCursorRef.current);
      const startFrom =
        nextBuf.length === 1 && focused >= 0
          ? (focused + 1) % orderedEntries.length
          : 0;
      let hitIdx = -1;
      for (let off = 0; off < orderedEntries.length; off++) {
        const idx = (startFrom + off) % orderedEntries.length;
        if (orderedEntries[idx].name.toLowerCase().startsWith(nextBuf)) {
          hitIdx = idx;
          break;
        }
      }
      if (hitIdx >= 0) selectSingle(hitIdx);
    }
  };

  const openFileContextMenu = async (e: React.MouseEvent, entry?: FileEntry) => {
    e.preventDefault();
    e.stopPropagation();
    setActivePane(pane.id);

    let effectiveSelection = selectedPaths;
    if (entry && !selectedPaths.has(entry.path)) {
      effectiveSelection = new Set([entry.path]);
      setSelectedPaths(effectiveSelection);
      const cursor = cursorAt(
        orderedEntries,
        orderedEntries.findIndex((x) => x.path === entry.path)
      );
      focusCursorRef.current = cursor;
      anchorCursorRef.current = cursor;
    }
    // The menu commands get their items passed in: when they run, this function still sees the
    // selection from before the right click
    const targets = displayedEntries.filter((x) => effectiveSelection.has(x.path));

    if (!e.altKey && !isZipView && !isRecursiveSearchActive) {
      const isBackground = !entry;
      const targetPaths = isBackground
        ? [activeTab.path]
        : Array.from(effectiveSelection);

      try {
        const verb = await api.showShellContextMenu(
          targetPaths,
          isBackground,
          e.shiftKey
        );
        if (verb === "rename" && entry) {
          startRename(entry);
        } else if (verb === "open" && entry && entry.isDir && targetPaths.length === 1) {
          navigateTab(pane.id, entry.path);
        } else if (verb) {
          triggerPaneRefresh();
          setTimeout(() => triggerPaneRefresh(), 350);
        }
        return;
      } catch {
        // Fall back to built-in menu below
      }
    }

    const activeGrp = useExplorerStore.getState().getActiveGroup();
    const otherPanes = activeGrp.panes
      .slice(0, visiblePaneCount(layout))
      .filter((p) => p.id !== pane.id);
    const items = buildFileContextMenuItems({
      entry,
      paneId: pane.id,
      activePath: activeTab.path,
      isRecursiveSearchActive,
      effectiveSelection,
      allPanes: activeGrp.panes,
      otherPanes,
      onOpenEntry: (target, newTab) => void openEntry(target, newTab),
      onRevealSearchResult: (fileParent, entryPath) => {
        savedViewsRef.current.set(normalizePathKey(fileParent), {
          scrollTop: 0,
          selectedPath: entryPath,
        });
        setTabRecursiveSearch(pane.id, false);
        setTabFilter(pane.id, "");
        navigateTab(pane.id, fileParent);
      },
      onQuickPreview: () => triggerQuickPreview(entry),
      onNavigatePane: navigateTab,
      onViewZip: setZipViewerPath,
      onExtractZip: (target) => void doExtractZip(target),
      onSendToOtherPane: (isMove) => void doSendToOtherPane(isMove, targets),
      onCopyOrCut: (paths, mode) => void copyOrCutToClipboard(paths, mode),
      onPaste: () => void doPaste(),
      onStartCreate: startCreate,
      onBatchRename: () => startBatchRename(targets),
      onStartRename: startRename,
      onDelete: (perm) => void doDelete(perm, targets),
      onRefreshPane: () => triggerPaneRefresh(pane.id),
      onPushToast: pushToast,
    });

    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const openDriveContextMenu = async (e: React.MouseEvent, drive: DriveInfo) => {
    e.preventDefault();
    e.stopPropagation();
    setActivePane(pane.id);
    setSelectedDrivePath(drive.path);

    try {
      const verb = await api.showShellContextMenu([drive.path], false, e.shiftKey);
      if (verb === "open") {
        navigateTab(pane.id, drive.path);
      } else if (verb) {
        triggerPaneRefresh();
      }
      return;
    } catch {
      // Fallback below
    }

    const activeGrp = useExplorerStore.getState().getActiveGroup();
    const otherPanes = activeGrp.panes
      .slice(0, visiblePaneCount(layout))
      .filter((p) => p.id !== pane.id);
    const items = buildDriveContextMenuItems({
      drive,
      paneId: pane.id,
      allPanes: activeGrp.panes,
      otherPanes,
      onNavigate: navigateTab,
      onOpenNewTab: (pid, path) => openTab(pid, path, { activate: true }),
    });
    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const openFileContextMenuRef = useRef(openFileContextMenu);
  openFileContextMenuRef.current = openFileContextMenu;
  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent, entry: FileEntry) => {
      void openFileContextMenuRef.current(e, entry);
    },
    []
  );

  const cutSet = useMemo(() => {
    if (!clipboard || clipboard.mode !== "cut") return new Set<string>();
    return new Set(clipboard.paths.map(normalizePathKey));
  }, [clipboard]);

  const toggleDateGroup = (id: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const getRelativeSubPath = (fullPath: string): string | undefined => {
    if (!isRecursiveSearchActive) return undefined;
    const parent = getParentDir(fullPath);
    if (!parent) return undefined;
    const rootNorm = normalizePathKey(activeTab.path);
    const parentNorm = normalizePathKey(parent);
    if (parentNorm === rootNorm) return undefined;
    if (parentNorm.startsWith(rootNorm)) {
      return parent.slice(activeTab.path.length).replace(/^\\+/, "");
    }
    return parent;
  };

  return (
    <section
      data-pane-id={pane.id}
      data-drop-pane-dir={isPcView ? undefined : activeTab.path}
      className={`pane${isActive ? " active" : ""}`}
      onMouseDown={() => {
        if (!isActive) setActivePane(pane.id);
      }}
    >
      <TabBar pane={pane} />

      <div className="pane-body">
        {isPcView ? (
          <PcDriveView
            drives={filteredDrives}
            largePathIcons={largePathIcons}
            selectedDrivePath={selectedDrivePath}
            onSelectDrive={(p) => {
              setActivePane(pane.id);
              setSelectedDrivePath(p);
            }}
            onOpenDrive={(p, newTab) =>
              newTab
                ? openTab(pane.id, p, { activate: true })
                : navigateTab(pane.id, p)
            }
            onDriveContextMenu={openDriveContextMenu}
          />
        ) : (
          <div className="pane-list-col">
            <PaneBanners
              loading={loading}
              isZipView={isZipView}
              zipVirtual={zipVirtual}
              onExtractAllZip={async () => {
                if (!zipVirtual) return;
                const parent = getParentDir(zipVirtual.zipPath);
                if (!parent) return;
                const stem = getTabTitle(zipVirtual.zipPath).replace(/\.zip$/i, "");
                const destDir = joinPath(parent, stem);
                try {
                  const res = await api.extractZip(zipVirtual.zipPath, destDir, true);
                  pushToast(res.message, "success");
                  triggerPaneRefresh();
                } catch (err) {
                  pushToast(String(err), "error");
                }
              }}
              onCloseZipView={() => {
                if (!zipVirtual) return;
                const parent = getParentDir(zipVirtual.zipPath);
                if (parent) navigateTab(pane.id, parent);
              }}
              isRecursiveSearchActive={isRecursiveSearchActive}
              searchQuery={activeTab.filterQuery}
              searchScanning={searchScanning}
              searchResultCount={displayedEntries.length}
              searchTruncated={searchTruncated}
              searchScannedDirs={searchScannedDirs}
              onCancelSearch={() => {
                api.cancelRecursiveSearch(pane.id).catch(() => {});
                setSearchScanning(false);
              }}
              onExitSearch={() => {
                setTabRecursiveSearch(pane.id, false);
                setTabFilter(pane.id, "");
              }}
              creatingKind={creatingKind}
              createDraft={createDraft}
              onCreateDraftChange={setCreateDraft}
              onCommitCreate={commitCreate}
              onCancelCreate={() => setCreatingKind(null)}
              showDetailsHeader={viewMode === "details"}
              headerRef={headerRef}
              colWidths={colWidths}
              sortField={sortField}
              sortDir={sortDir}
              onSort={(field) =>
                setTabSort(
                  pane.id,
                  field,
                  // The header shows the date order, which the tab itself knows nothing about
                  isImplicitDateSort ? "asc" : undefined
                )
              }
              onStartColResize={startColResize}
            />

            <div
              ref={attachScroll}
              tabIndex={0}
              className="filelist-scroll"
              onScroll={(e) => {
                if (headerRef.current) {
                  headerRef.current.scrollLeft = e.currentTarget.scrollLeft;
                }
              }}
              onPointerDown={handleMarqueePointerDown}
              onKeyDown={handleKeyDown}
              onClick={(e) => {
                if (suppressNextEmptyClickRef.current) return;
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
              onContextMenu={(e) => void openFileContextMenu(e)}
            >
              {marquee && (
                <div
                  className="marquee-selection-box"
                  style={{
                    left: marquee.left,
                    top: marquee.top,
                    width: marquee.width,
                    height: marquee.height,
                  }}
                />
              )}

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
              ) : displayedEntries.length === 0 && !loading && !searchScanning ? (
                <div className="pane-empty-state" data-empty-space="1">
                  <div className="pane-empty-icon">
                    <FolderOpen size={20} strokeWidth={1.6} />
                  </div>
                  <span>
                    {activeTab.filterQuery
                      ? "条件に一致する項目はありません。"
                      : "このフォルダーは空です（余白をダブルクリックで上の階層へ）"}
                  </span>
                </div>
              ) : (
                <div
                  data-empty-space="1"
                  style={{
                    height: `${rowVirtualizer.getTotalSize()}px`,
                    minWidth:
                      viewMode === "details" ? `${totalColsWidth + 4}px` : "100%",
                    width: "100%",
                    position: "relative",
                  }}
                >
                  {rowVirtualizer.getVirtualItems().map((vRow) => {
                    const rowItem = virtualRows[vRow.index];
                    if (!rowItem) return null;

                    if (rowItem.kind === "group") {
                      return (
                        <div
                          key={`grp-${rowItem.id}`}
                          className="date-group-row"
                          style={{
                            height: "34px",
                            transform: `translateY(${vRow.start}px)`,
                          }}
                        >
                          <button
                            type="button"
                            className="date-group-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleDateGroup(rowItem.id);
                            }}
                          >
                            {rowItem.collapsed ? (
                              <ChevronRight size={13} />
                            ) : (
                              <ChevronDown size={13} />
                            )}
                            <span>{rowItem.label}</span>
                            <span className="date-group-count">
                              ({rowItem.count})
                            </span>
                            <span className="date-group-line" />
                          </button>
                        </div>
                      );
                    }

                    if (rowItem.kind === "detail") {
                      const entry = rowItem.entry;
                      const pathKey = normalizePathKey(entry.path);
                      const typeInfo = entry.isDir
                        ? shellTypes["__dir__"]
                        : shellTypes[entry.extension] ?? shellTypes["__file__"];
                      const typeLabel =
                        typeInfo?.typeName ||
                        (entry.isDir
                          ? "ファイル フォルダー"
                          : entry.extension
                          ? `${entry.extension.toUpperCase()} ファイル`
                          : "ファイル");
                      const fsize = entry.isDir ? folderSizes[pathKey] : undefined;
                      const numericSize = entry.isDir
                        ? showFolderSizes && fsize
                          ? fsize.size
                          : 0
                        : entry.size;
                      const barPct =
                        showSizeBars && maxItemSize > 0 && numericSize > 0
                          ? Math.max(
                              4,
                              Math.min(92, (numericSize / maxItemSize) * 92)
                            )
                          : 0;

                      return (
                        <FileDetailsRow
                          key={entry.path}
                          entry={entry}
                          entryIndex={rowItem.entryIndex}
                          startY={vRow.start}
                          rowHeight={rowHeight}
                          colWidths={colWidths}
                          totalColsWidth={totalColsWidth}
                          isSelected={selectedPaths.has(entry.path)}
                          isCut={cutSet.has(pathKey)}
                          isRenaming={renamingPath === entry.path}
                          renameDraft={renameDraft}
                          onRenameDraftChange={setRenameDraft}
                          onCommitRename={handleCommitRename}
                          onCancelRename={handleCancelRename}
                          iconUrl={typeInfo?.smallIcon}
                          typeLabel={typeLabel}
                          thumbUrl={
                            !isZipView &&
                            !entry.isDir &&
                            isThumbnailMediaExt(entry.extension)
                              ? api.getThumbnailUrl(
                                  entry.path,
                                  entry.modifiedMs,
                                  thumbSize
                                )
                              : undefined
                          }
                          overlay={
                            showShellOverlays
                              ? itemOverlays[`S|${pathKey}`]
                              : undefined
                          }
                          showFolderSizes={showFolderSizes}
                          folderSize={fsize}
                          isCalculating={
                            entry.isDir && calculatingDirs.has(pathKey)
                          }
                          barPct={barPct}
                          subPathLabel={getRelativeSubPath(entry.path)}
                          onRowClick={handleRowClick}
                          onRowDoubleClick={handleRowDoubleClick}
                          onRowMiddleClick={handleRowMiddleClick}
                          onRowContextMenu={handleRowContextMenu}
                          onRowPointerDragStart={handleFilePointerDragStart}
                        />
                      );
                    }

                    return (
                      <div
                        key={`grid-${vRow.index}`}
                        className="icon-grid-row"
                        data-empty-space="1"
                        style={{
                          transform: `translateY(${vRow.start}px)`,
                          height: tileRowHeight,
                        }}
                      >
                        {rowItem.entries.map(({ entry, entryIndex }) => {
                          const pathKey = normalizePathKey(entry.path);
                          const typeInfo = entry.isDir
                            ? shellTypes["__dir__"]
                            : shellTypes[entry.extension] ??
                              shellTypes["__file__"];
                          return (
                            <FileGridTile
                              key={entry.path}
                              entry={entry}
                              entryIndex={entryIndex}
                              viewMode={viewMode}
                              tileWidth={tileWidth}
                              isSelected={selectedPaths.has(entry.path)}
                              isCut={cutSet.has(pathKey)}
                              isRenaming={renamingPath === entry.path}
                              renameDraft={renameDraft}
                              onRenameDraftChange={setRenameDraft}
                              onCommitRename={handleCommitRename}
                              onCancelRename={handleCancelRename}
                              iconUrl={
                                typeInfo?.largeIcon ?? typeInfo?.smallIcon
                              }
                              thumbUrl={
                                !isZipView &&
                                !entry.isDir &&
                                isThumbnailMediaExt(entry.extension)
                                  ? api.getThumbnailUrl(
                                      entry.path,
                                      entry.modifiedMs,
                                      thumbSize
                                    )
                                  : undefined
                              }
                              overlay={
                                showShellOverlays
                                  ? itemOverlays[`L|${pathKey}`]
                                  : undefined
                              }
                              showFolderSizes={showFolderSizes}
                              folderSize={
                                entry.isDir ? folderSizes[pathKey] : undefined
                              }
                              onTileClick={handleRowClick}
                              onTileDoubleClick={handleRowDoubleClick}
                              onTileMiddleClick={handleRowMiddleClick}
                              onTileContextMenu={handleRowContextMenu}
                              onTilePointerDragStart={handleFilePointerDragStart}
                            />
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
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
