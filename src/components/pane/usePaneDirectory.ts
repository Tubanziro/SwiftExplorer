import { useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { useExplorerStore } from "../../store/explorerStore";
import type {
  FileEntry,
  FolderSizeSummary,
  ItemOverlayResult,
} from "../../types";
import {
  getParentDir,
  isPcPath,
  isZipVirtualPath,
  nextRequestId,
  normalizePathKey,
  PC_PATH,
} from "../../utils";
import type { VirtualRowItem } from "./usePaneViewModel";

/** Overlay handlers are slow: small batches let the first ones show up early. */
const OVERLAY_BATCH_SIZE = 40;

interface UsePaneDirectoryParams {
  paneId: string;
  activeGroupId: string;
  activePath: string;
  filterQuery: string;
  showHidden: boolean;
  showFolderSizes: boolean;
  showShellOverlays: boolean;
  refreshCounter: number;
  isPcView: boolean;
  isZipView: boolean;
  isRecursiveSearchActive: boolean;
  overlayIsLarge: boolean;
}

export function usePaneDirectory({
  paneId,
  activeGroupId,
  activePath,
  filterQuery,
  showHidden,
  showFolderSizes,
  showShellOverlays,
  refreshCounter,
  isPcView,
  isZipView,
  isRecursiveSearchActive,
  overlayIsLarge,
}: UsePaneDirectoryParams) {
  const mergeShellTypes = useExplorerStore((s) => s.mergeShellTypes);

  const [entries, setEntries] = useState<FileEntry[]>([]);
  // The folder `entries` belong to. While another one is loading, they are still the old ones.
  const [loadedPath, setLoadedPath] = useState<string | null>(null);
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Recursive search state
  const [searchResults, setSearchResults] = useState<FileEntry[]>([]);
  const [searchScanning, setSearchScanning] = useState(false);
  const [searchScannedDirs, setSearchScannedDirs] = useState(0);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const searchIdRef = useRef(0);

  // Folder sizes (batched flush)
  const [folderSizes, setFolderSizes] = useState<Record<string, FolderSizeSummary>>({});
  const [calculatingDirs, setCalculatingDirs] = useState<Set<string>>(new Set());
  const pendingSizesRef = useRef<Record<string, FolderSizeSummary>>({});
  const sizeFlushTimerRef = useRef<number | null>(null);

  // Shell overlays (generation-tracked)
  const [itemOverlays, setItemOverlays] = useState<Record<string, ItemOverlayResult>>({});
  const requestedOverlaysRef = useRef<Set<string>>(new Set());
  const overlayGenRef = useRef<number>(0);

  const folderSizeReqIdRef = useRef<number>(0);

  // Bump overlay generation on path switch or manual refresh to cancel stale STA batches
  useEffect(() => {
    const nextGen = nextRequestId();
    overlayGenRef.current = nextGen;
    requestedOverlaysRef.current.clear();
    setItemOverlays({});
    api.cancelOverlays(paneId, nextGen).catch(() => {});
  }, [paneId, activePath, refreshCounter, showShellOverlays]);

  // Load directory contents + Windows shell icons/type names (decoupled from showFolderSizes toggle)
  useEffect(() => {
    let cancelled = false;
    // Sizes still arriving for the previous folder are of no use any more
    folderSizeReqIdRef.current = nextRequestId();
    pendingSizesRef.current = {};

    if (isPcPath(activePath)) {
      setLoadedPath(activePath);
      setEntries([]);
      setParentPath(null);
      setFolderSizes({});
      setCalculatingDirs(new Set());
      setError(null);
      setLoading(false);
      api.cancelFolderSizes(paneId).catch(() => {});
      return;
    }

    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.listDirectory(activePath, showHidden);
        if (cancelled) return;

        setLoadedPath(activePath);
        setEntries(res.entries);
        setParentPath(res.parent ?? PC_PATH);

        if (isZipVirtualPath(activePath)) {
          const zipSizes: Record<string, FolderSizeSummary> = {};
          for (const e of res.entries) {
            if (e.isDir) {
              zipSizes[normalizePathKey(e.path)] = {
                size: e.size,
                fileCount: 0,
                dirCount: 0,
              };
            }
          }
          setFolderSizes(zipSizes);
          setCalculatingDirs(new Set());
          api.cancelFolderSizes(paneId).catch(() => {});
        } else {
          setFolderSizes({});
        }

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
      } catch (err) {
        if (cancelled) return;
        setLoadedPath(activePath);
        setEntries([]);
        setParentPath(getParentDir(activePath));
        setError(String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [
    activePath,
    showHidden,
    refreshCounter,
    paneId,
    activeGroupId,
    mergeShellTypes,
  ]);

  // Request or cancel async folder size calculations independently of directory listing
  useEffect(() => {
    if (isPcPath(activePath) || isZipVirtualPath(activePath)) {
      return;
    }
    // Not the entries of this folder yet
    if (loadedPath !== activePath) return;
    const dirPaths = entries.filter((e) => e.isDir).map((e) => e.path);
    if (showFolderSizes && dirPaths.length > 0) {
      const reqId = nextRequestId();
      folderSizeReqIdRef.current = reqId;
      pendingSizesRef.current = {};
      setCalculatingDirs(new Set(dirPaths.map(normalizePathKey)));
      api.requestFolderSizes(paneId, reqId, dirPaths, false).catch(() => {});
    } else {
      setCalculatingDirs(new Set());
      api.cancelFolderSizes(paneId).catch(() => {});
    }
  }, [entries, loadedPath, showFolderSizes, activePath, paneId]);

  // Batched folder size updates (80ms window avoids sorting & re-rendering 100x/sec)
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    const flushPending = () => {
      sizeFlushTimerRef.current = null;
      const batch = pendingSizesRef.current;
      const keys = Object.keys(batch);
      if (keys.length === 0) return;
      pendingSizesRef.current = {};

      setFolderSizes((prev) => ({ ...prev, ...batch }));
      setCalculatingDirs((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const k of keys) {
          if (next.delete(k)) changed = true;
        }
        return changed ? next : prev;
      });
    };

    api
      .onFolderSizeUpdate((ev) => {
        if (ev.paneId !== paneId || ev.requestId !== folderSizeReqIdRef.current) {
          return;
        }
        const key = normalizePathKey(ev.path);
        pendingSizesRef.current[key] = {
          size: ev.size,
          fileCount: ev.fileCount,
          dirCount: ev.dirCount,
        };
        if (sizeFlushTimerRef.current === null) {
          sizeFlushTimerRef.current = window.setTimeout(flushPending, 80);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
      if (sizeFlushTimerRef.current !== null) {
        clearTimeout(sizeFlushTimerRef.current);
        sizeFlushTimerRef.current = null;
      }
    };
  }, [paneId]);

  // Recursive search streaming listener
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    api
      .onSearchBatch((ev) => {
        if (ev.paneId !== paneId || ev.searchId !== searchIdRef.current) return;
        setSearchScannedDirs(ev.scannedDirs);
        if (ev.entries.length > 0) {
          setSearchResults((prev) => [...prev, ...ev.entries]);
          const existingTypes = useExplorerStore.getState().shellTypes;
          const missing = Array.from(
            new Set(
              ev.entries
                .filter((e) => !e.isDir && e.extension && !existingTypes[e.extension])
                .map((e) => e.extension)
            )
          );
          if (missing.length > 0) {
            api
              .getShellTypes(missing)
              .then((t) => mergeShellTypes(t))
              .catch(() => {});
          }
        }
        if (ev.done) {
          setSearchScanning(false);
          setSearchTruncated(ev.truncated);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [paneId, mergeShellTypes]);

  // Recursive search trigger
  useEffect(() => {
    // Taken right away, so that hits of the previous search are not added to the new results
    const sid = nextRequestId();
    searchIdRef.current = sid;
    setSearchResults([]);
    setSearchScannedDirs(0);
    setSearchTruncated(false);
    setSearchScanning(isRecursiveSearchActive);
    if (!isRecursiveSearchActive) {
      api.cancelRecursiveSearch(paneId).catch(() => {});
      return;
    }

    const q = filterQuery.trim();
    const timer = window.setTimeout(() => {
      api
        .startRecursiveSearch(paneId, sid, activePath, q, showHidden)
        .catch(() => {
          if (searchIdRef.current === sid) setSearchScanning(false);
        });
    }, 220);

    return () => {
      clearTimeout(timer);
    };
    // The query only matters while searching; otherwise it just filters the list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isRecursiveSearchActive,
    isRecursiveSearchActive ? filterQuery : "",
    activePath,
    showHidden,
    paneId,
  ]);

  /** `indices` in order of importance: rows on screen first, then those rendered in advance. */
  const requestVisibleOverlays = (
    indices: number[],
    virtualRows: VirtualRowItem[]
  ) => {
    if (isPcView || isZipView || !showShellOverlays) return;
    if (!isRecursiveSearchActive && loadedPath !== activePath) return;
    const toFetch: string[] = [];
    for (const idx of indices) {
      const item = virtualRows[idx];
      if (!item || item.kind === "group") continue;
      const list =
        item.kind === "detail"
          ? [item.entry]
          : item.entries.map((x) => x.entry);
      for (const e of list) {
        const oKey = `${overlayIsLarge ? "L" : "S"}|${normalizePathKey(e.path)}`;
        if (requestedOverlaysRef.current.has(oKey)) continue;
        requestedOverlaysRef.current.add(oKey);
        toFetch.push(e.path);
      }
    }
    for (let i = 0; i < toFetch.length; i += OVERLAY_BATCH_SIZE) {
      fetchOverlayBatch(toFetch.slice(i, i + OVERLAY_BATCH_SIZE));
    }
  };

  const fetchOverlayBatch = (paths: string[]) => {
    const gen = overlayGenRef.current;
    api
      .getItemOverlays(paths, overlayIsLarge, paneId, gen)
      .then((res) => {
        if (gen !== overlayGenRef.current) return;
        const entriesRes = Object.entries(res);
        if (entriesRes.length === 0) return;
        setItemOverlays((prev) => {
          const next = { ...prev };
          for (const [p, ov] of entriesRes) {
            next[`${overlayIsLarge ? "L" : "S"}|${normalizePathKey(p)}`] = ov;
          }
          return next;
        });
      })
      .catch(() => {
        if (gen === overlayGenRef.current) {
          for (const p of paths) {
            requestedOverlaysRef.current.delete(
              `${overlayIsLarge ? "L" : "S"}|${normalizePathKey(p)}`
            );
          }
        }
      });
  };

  return {
    entries,
    isLoaded: loadedPath === activePath,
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
  };
}
