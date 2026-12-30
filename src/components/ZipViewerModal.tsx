import React, { useEffect, useMemo, useRef, useState } from "react";
import { Archive, File, Folder, FolderOutput, Search, X } from "lucide-react";
import { api } from "../api";
import { useExplorerStore } from "../store/explorerStore";
import type { ZipEntryInfo } from "../types";
import { formatBytes, getParentDir, getTabTitle, joinPath } from "../utils";
import { useModalA11y } from "../utils/useModalA11y";

const MAX_ROWS = 500;

export const ZipViewerModal: React.FC = () => {
  const zipPath = useExplorerStore((s) => s.zipViewerPath);
  const setZipViewerPath = useExplorerStore((s) => s.setZipViewerPath);
  const triggerPaneRefresh = useExplorerStore((s) => s.triggerPaneRefresh);
  const pushToast = useExplorerStore((s) => s.pushToast);

  const [entries, setEntries] = useState<ZipEntryInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useModalA11y(Boolean(zipPath), cardRef, () => {
    if (!extracting) setZipViewerPath(null);
  });

  useEffect(() => {
    if (!zipPath) return;
    let cancelled = false;
    setEntries([]);
    setLoading(true);
    setError(null);
    setQuery("");
    api
      .listZipEntries(zipPath)
      .then((res) => {
        if (!cancelled) setEntries(res);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [zipPath]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, query]);

  const totals = useMemo(() => {
    let raw = 0;
    let comp = 0;
    let files = 0;
    for (const e of entries) {
      if (!e.isDir) {
        files++;
        raw += e.size;
        comp += e.compressedSize;
      }
    }
    return { raw, comp, files };
  }, [entries]);

  if (!zipPath) return null;

  const zipName = getTabTitle(zipPath);
  const stem = zipName.replace(/\.zip$/i, "");
  const parentDir = getParentDir(zipPath) ?? "";

  const doExtract = async (intoSubfolder: boolean) => {
    if (!parentDir || extracting) return;
    const destDir = intoSubfolder ? joinPath(parentDir, stem) : parentDir;
    setExtracting(true);
    try {
      const res = await api.extractZip(zipPath, destDir, intoSubfolder);
      pushToast(res.message, "success");
      setZipViewerPath(null);
      triggerPaneRefresh();
    } catch (err) {
      pushToast(String(err), "error");
    } finally {
      setExtracting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`ZIP アーカイブ: ${zipName}`}
      onMouseDown={() => !extracting && setZipViewerPath(null)}
    >
      <div
        ref={cardRef}
        className="modal-card zip-viewer-card"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <Archive size={15} color="var(--accent)" />
            <span className="truncate">{zipName}</span>
            <span style={{ fontSize: 11.5, color: "var(--text-muted)", fontWeight: 400 }}>
              ({totals.files} ファイル / {formatBytes(totals.raw)})
            </span>
          </span>
          <button
            type="button"
            className="nav-ghost-btn"
            aria-label="閉じる"
            onClick={() => !extracting && setZipViewerPath(null)}
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ gap: 8 }}>
          <div className="search-box" style={{ width: "100%" }}>
            <Search size={13} color="var(--text-muted)" />
            <input
              className="search-input"
              placeholder="アーカイブ内を絞り込み..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="zip-table">
            <div className="zip-table-hdr">
              <span>名前</span>
              <span style={{ textAlign: "right" }}>元サイズ</span>
              <span style={{ textAlign: "right" }}>圧縮後</span>
              <span>更新日時</span>
            </div>
            <div className="zip-table-scroll">
              {loading ? (
                <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)" }}>
                  読み込み中...
                </div>
              ) : error ? (
                <div style={{ padding: 20, textAlign: "center", color: "var(--danger)" }}>
                  {error}
                </div>
              ) : filtered.length === 0 ? (
                <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)" }}>
                  該当する項目はありません
                </div>
              ) : (
                filtered.slice(0, MAX_ROWS).map((item, idx) => (
                  <div key={`${item.name}-${idx}`} className="zip-table-row">
                    <span className="zip-row-name" title={item.name}>
                      {item.isDir ? (
                        <Folder size={13} color="#e5a93c" style={{ flexShrink: 0 }} />
                      ) : (
                        <File size={13} color="var(--text-muted)" style={{ flexShrink: 0 }} />
                      )}
                      <span className="truncate">{item.name}</span>
                    </span>
                    <span style={{ textAlign: "right", color: "var(--text-sub)" }}>
                      {item.isDir ? "" : formatBytes(item.size)}
                    </span>
                    <span style={{ textAlign: "right", color: "var(--text-muted)" }}>
                      {item.isDir ? "" : formatBytes(item.compressedSize)}
                    </span>
                    <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                      {item.modified}
                    </span>
                  </div>
                ))
              )}
              {!loading && filtered.length > MAX_ROWS && (
                <div style={{ padding: 10, textAlign: "center", color: "var(--text-muted)" }}>
                  他 {(filtered.length - MAX_ROWS).toLocaleString()} 件は表示していません（絞り込みで探せます）
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: "space-between" }}>
          <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
            圧縮率:{" "}
            {totals.raw > 0
              ? `${Math.max(0, Math.round((1 - totals.comp / totals.raw) * 100))}%`
              : "—"}
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="btn"
              disabled={extracting}
              onClick={() => doExtract(false)}
            >
              <FolderOutput size={13} />
              <span>ここに展開</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={extracting}
              onClick={() => doExtract(true)}
            >
              <FolderOutput size={13} />
              <span>「{stem}」へ展開</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
