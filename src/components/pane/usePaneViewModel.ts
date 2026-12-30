import { useMemo } from "react";
import type {
  DriveInfo,
  FileEntry,
  FolderSizeSummary,
  ShellTypeInfo,
  SortDirection,
  SortField,
  ViewMode,
} from "../../types";
import {
  fileCollator,
  getDateGroupBucket,
  normalizePathKey,
} from "../../utils";
import { compileEntryFilter } from "../../utils/entryFilter";
import { getGridColumns } from "./gridMetrics";

const EMPTY_FOLDER_SIZES: Record<string, FolderSizeSummary> = {};

export type VirtualRowItem =
  | { kind: "group"; id: string; label: string; count: number; collapsed: boolean }
  | { kind: "detail"; entry: FileEntry; entryIndex: number }
  | { kind: "grid"; entries: { entry: FileEntry; entryIndex: number }[] };

interface UsePaneViewModelParams {
  entries: FileEntry[];
  searchResults: FileEntry[];
  isPcView: boolean;
  isRecursiveSearchActive: boolean;
  filterQuery: string;
  sortField: SortField;
  sortDir: SortDirection;
  shouldGroupByDate: boolean;
  collapsedGroups: Record<string, boolean>;
  viewMode: ViewMode;
  containerWidth: number;
  folderSizes: Record<string, FolderSizeSummary>;
  showFolderSizes: boolean;
  shellTypes: Record<string, ShellTypeInfo>;
  selectedPaths: Set<string>;
  drives: DriveInfo[];
}

export function usePaneViewModel({
  entries,
  searchResults,
  isPcView,
  isRecursiveSearchActive,
  filterQuery,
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
}: UsePaneViewModelParams) {
  // Only re-sort when folderSizes updates if the active sort field is "size"
  const sortFolderSizes = sortField === "size" ? folderSizes : EMPTY_FOLDER_SIZES;

  const displayedEntries = useMemo(() => {
    const sourceList = isRecursiveSearchActive ? searchResults : entries;
    const predicate = isRecursiveSearchActive ? null : compileEntryFilter(filterQuery);
    const filtered = predicate ? sourceList.filter(predicate) : sourceList;

    const dirMult = sortDir === "asc" ? 1 : -1;

    return [...filtered].sort((a, b) => {
      // Date groups contain folders and files alike: within them only the date counts
      const mixed = sortField === "size" || (shouldGroupByDate && sortField === "modified");
      if (!mixed && a.isDir !== b.isDir) {
        return a.isDir ? -1 : 1;
      }
      let cmp = 0;
      switch (sortField) {
        case "name":
          cmp = fileCollator.compare(a.name, b.name);
          break;
        case "size": {
          const sa = a.isDir
            ? sortFolderSizes[normalizePathKey(a.path)]?.size ?? -1
            : a.size;
          const sb = b.isDir
            ? sortFolderSizes[normalizePathKey(b.path)]?.size ?? -1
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
          cmp = fileCollator.compare(ta, tb);
          break;
        }
        case "modified":
          cmp = a.modifiedMs - b.modifiedMs;
          break;
      }
      if (cmp === 0) return fileCollator.compare(a.name, b.name);
      return cmp * dirMult;
    });
  }, [
    isRecursiveSearchActive,
    searchResults,
    entries,
    filterQuery,
    sortField,
    sortDir,
    shouldGroupByDate,
    sortFolderSizes,
    shellTypes,
  ]);

  const filteredDrives = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return drives;
    return drives.filter((d) =>
      `${d.label} ${d.letter} ${d.path}`.toLowerCase().includes(q)
    );
  }, [drives, filterQuery]);

  const { orderedEntries, virtualRows } = useMemo(() => {
    const cols = getGridColumns(containerWidth, viewMode);

    if (!shouldGroupByDate) {
      const rows: VirtualRowItem[] = [];
      if (viewMode === "details") {
        displayedEntries.forEach((entry, idx) => {
          rows.push({ kind: "detail", entry, entryIndex: idx });
        });
      } else {
        for (let i = 0; i < displayedEntries.length; i += cols) {
          rows.push({
            kind: "grid",
            entries: displayedEntries
              .slice(i, i + cols)
              .map((entry, off) => ({ entry, entryIndex: i + off })),
          });
        }
      }
      return { orderedEntries: displayedEntries, virtualRows: rows };
    }

    const now = new Date();
    const buckets = new Map<
      string,
      { id: string; label: string; order: number; items: FileEntry[] }
    >();
    for (const entry of displayedEntries) {
      const b = getDateGroupBucket(entry.modifiedMs, now);
      let grp = buckets.get(b.id);
      if (!grp) {
        grp = { id: b.id, label: b.label, order: b.order, items: [] };
        buckets.set(b.id, grp);
      }
      grp.items.push(entry);
    }

    const sortedGroups = Array.from(buckets.values()).sort(
      (a, b) => a.order - b.order
    );

    const flat: FileEntry[] = [];
    const rows: VirtualRowItem[] = [];
    for (const grp of sortedGroups) {
      const collapsed = Boolean(collapsedGroups[grp.id]);
      rows.push({
        kind: "group",
        id: grp.id,
        label: grp.label,
        count: grp.items.length,
        collapsed,
      });
      if (!collapsed) {
        if (viewMode === "details") {
          for (const entry of grp.items) {
            const entryIndex = flat.length;
            flat.push(entry);
            rows.push({ kind: "detail", entry, entryIndex });
          }
        } else {
          for (let i = 0; i < grp.items.length; i += cols) {
            const slice = grp.items.slice(i, i + cols).map((entry) => {
              const entryIndex = flat.length;
              flat.push(entry);
              return { entry, entryIndex };
            });
            rows.push({ kind: "grid", entries: slice });
          }
        }
      }
    }
    return { orderedEntries: flat, virtualRows: rows };
  }, [displayedEntries, shouldGroupByDate, collapsedGroups, viewMode, containerWidth]);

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

  const maxItemSize = useMemo(() => {
    let max = 0;
    for (const e of displayedEntries) {
      const sz = e.isDir
        ? showFolderSizes
          ? folderSizes[normalizePathKey(e.path)]?.size ?? 0
          : 0
        : e.size;
      if (sz > max) max = sz;
    }
    return max;
  }, [displayedEntries, folderSizes, showFolderSizes]);

  return {
    displayedEntries,
    filteredDrives,
    orderedEntries,
    virtualRows,
    selectedBytes,
    maxItemSize,
  };
}
