import React from "react";
import {
  Archive,
  ChevronDown,
  ChevronUp,
  FolderOutput,
  Loader2,
  Search,
  X,
} from "lucide-react";
import type { ColumnWidths, SortDirection, SortField } from "../../types";
import { getTabTitle } from "../../utils";

interface PaneBannersProps {
  loading: boolean;
  isZipView: boolean;
  zipVirtual: { zipPath: string; innerPath: string } | null;
  onExtractAllZip: () => void;
  onCloseZipView: () => void;
  isRecursiveSearchActive: boolean;
  searchQuery: string;
  searchScanning: boolean;
  searchResultCount: number;
  searchTruncated: boolean;
  searchScannedDirs: number;
  onCancelSearch: () => void;
  onExitSearch: () => void;
  creatingKind: "folder" | "file" | null;
  createDraft: string;
  onCreateDraftChange: (v: string) => void;
  onCommitCreate: (e: React.FormEvent) => void;
  onCancelCreate: () => void;
  showDetailsHeader: boolean;
  headerRef: React.RefObject<HTMLDivElement | null>;
  colWidths: ColumnWidths;
  sortField: SortField;
  sortDir: SortDirection;
  onSort: (field: SortField) => void;
  onStartColResize: (
    col: "name" | "size" | "type" | "modified",
    e: React.MouseEvent
  ) => void;
}

export const PaneBanners: React.FC<PaneBannersProps> = ({
  loading,
  isZipView,
  zipVirtual,
  onExtractAllZip,
  onCloseZipView,
  isRecursiveSearchActive,
  searchQuery,
  searchScanning,
  searchResultCount,
  searchTruncated,
  searchScannedDirs,
  onCancelSearch,
  onExitSearch,
  creatingKind,
  createDraft,
  onCreateDraftChange,
  onCommitCreate,
  onCancelCreate,
  showDetailsHeader,
  headerRef,
  colWidths,
  sortField,
  sortDir,
  onSort,
  onStartColResize,
}) => {
  const renderSortChevron = (field: SortField) => {
    if (sortField !== field) return null;
    return sortDir === "asc" ? <ChevronUp size={11} /> : <ChevronDown size={11} />;
  };

  return (
    <>
      {(loading || searchScanning) && (
        <div className="pane-loading-track">
          <div className="pane-loading-bar" />
        </div>
      )}

      {isZipView && zipVirtual && (
        <div className="pane-info-banner zip-banner">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <Archive size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
            <span className="truncate">
              <strong>{getTabTitle(zipVirtual.zipPath)}</strong> の中身を閲覧中
              （Ctrl+C・ドラッグでコピー取り出し / 中の変更はできません）
            </span>
          </span>
          <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ height: 21, fontSize: 11, padding: "0 8px" }}
              onClick={onExtractAllZip}
            >
              <FolderOutput size={11} />
              <span>すべて展開</span>
            </button>
            <button
              type="button"
              className="btn"
              style={{ height: 21, fontSize: 11, padding: "0 7px" }}
              onClick={onCloseZipView}
            >
              閉じる
            </button>
          </div>
        </div>
      )}

      {isRecursiveSearchActive && (
        <div className="pane-info-banner search-banner">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {searchScanning ? (
              <Loader2 size={12} className="footer-spin" color="var(--accent)" />
            ) : (
              <Search size={12} color="var(--accent)" />
            )}
            <span>
              サブフォルダー検索「{searchQuery}」:{" "}
              <strong>{searchResultCount.toLocaleString()} 件</strong>
              {searchTruncated ? "（上限到達）" : ""} • 走査済み{" "}
              {searchScannedDirs.toLocaleString()} フォルダー
            </span>
          </span>
          <div style={{ display: "flex", gap: 4 }}>
            {searchScanning && (
              <button
                type="button"
                className="btn"
                style={{ height: 21, fontSize: 11, padding: "0 7px" }}
                onClick={onCancelSearch}
              >
                中断
              </button>
            )}
            <button
              type="button"
              className="btn"
              style={{ height: 21, fontSize: 11, padding: "0 7px" }}
              onClick={onExitSearch}
            >
              <X size={11} />
              終了
            </button>
          </div>
        </div>
      )}

      {creatingKind && (
        <form onSubmit={onCommitCreate} className="inline-create-bar">
          <span>
            {creatingKind === "folder" ? "新規フォルダー:" : "新規ファイル:"}
          </span>
          <input
            autoFocus
            className="file-rename-input"
            style={{ maxWidth: 240 }}
            value={createDraft}
            onChange={(e) => onCreateDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") onCancelCreate();
            }}
          />
          <button
            type="submit"
            className="btn btn-primary"
            style={{ height: 23, padding: "0 10px" }}
          >
            作成
          </button>
          <button
            type="button"
            className="btn"
            style={{ height: 23, padding: "0 9px" }}
            onClick={onCancelCreate}
          >
            中止
          </button>
        </form>
      )}

      {showDetailsHeader && (
        <div ref={headerRef} className="details-header">
          <div className="col-hdr-wrap" style={{ width: colWidths.name }}>
            <button
              type="button"
              className={`col-hdr-btn${sortField === "name" ? " sorted" : ""}`}
              onClick={() => onSort("name")}
            >
              <span>名前</span>
              {renderSortChevron("name")}
            </button>
            <div
              className="col-resizer"
              onMouseDown={(e) => onStartColResize("name", e)}
            />
          </div>

          <div className="col-hdr-wrap" style={{ width: colWidths.size }}>
            <button
              type="button"
              className={`col-hdr-btn right${sortField === "size" ? " sorted" : ""}`}
              onClick={() => onSort("size")}
            >
              {renderSortChevron("size")}
              <span>サイズ</span>
            </button>
            <div
              className="col-resizer"
              onMouseDown={(e) => onStartColResize("size", e)}
            />
          </div>

          <div className="col-hdr-wrap" style={{ width: colWidths.type }}>
            <button
              type="button"
              className={`col-hdr-btn${sortField === "type" ? " sorted" : ""}`}
              onClick={() => onSort("type")}
            >
              <span>項目の種類</span>
              {renderSortChevron("type")}
            </button>
            <div
              className="col-resizer"
              onMouseDown={(e) => onStartColResize("type", e)}
            />
          </div>

          <div className="col-hdr-wrap" style={{ width: colWidths.modified }}>
            <button
              type="button"
              className={`col-hdr-btn${sortField === "modified" ? " sorted" : ""}`}
              onClick={() => onSort("modified")}
            >
              <span>更新日時</span>
              {renderSortChevron("modified")}
            </button>
            <div
              className="col-resizer"
              onMouseDown={(e) => onStartColResize("modified", e)}
            />
          </div>
        </div>
      )}
    </>
  );
};
