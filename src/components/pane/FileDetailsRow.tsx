import React, { memo, useEffect, useRef, useState } from "react";
import { Cloud, Folder, Play } from "lucide-react";
import type {
  ColumnWidths,
  FileEntry,
  FolderSizeSummary,
  ItemOverlayResult,
} from "../../types";
import {
  formatBytes,
  formatDate,
  getRenameSelectionEnd,
  isVideoExt,
  isZipExt,
} from "../../utils";

interface FileDetailsRowProps {
  entry: FileEntry;
  entryIndex: number;
  startY: number;
  rowHeight: number;
  colWidths: ColumnWidths;
  totalColsWidth: number;
  isSelected: boolean;
  isCut: boolean;
  isRenaming: boolean;
  renameDraft: string;
  onRenameDraftChange: (v: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  iconUrl?: string | null;
  typeLabel: string;
  thumbUrl?: string;
  overlay?: ItemOverlayResult;
  showFolderSizes: boolean;
  folderSize?: FolderSizeSummary;
  isCalculating: boolean;
  barPct: number;
  subPathLabel?: string;
  onRowClick: (e: React.MouseEvent, entry: FileEntry, index: number) => void;
  onRowDoubleClick: (entry: FileEntry) => void;
  onRowMiddleClick: (entry: FileEntry) => void;
  onRowContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
  onRowPointerDragStart: (e: React.PointerEvent, entry: FileEntry) => void;
}

const FileDetailsRowInner: React.FC<FileDetailsRowProps> = ({
  entry,
  entryIndex,
  startY,
  rowHeight,
  colWidths,
  totalColsWidth,
  isSelected,
  isCut,
  isRenaming,
  renameDraft,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  iconUrl,
  typeLabel,
  thumbUrl,
  overlay,
  showFolderSizes,
  folderSize,
  isCalculating,
  barPct,
  subPathLabel,
  onRowClick,
  onRowDoubleClick,
  onRowMiddleClick,
  onRowContextMenu,
  onRowPointerDragStart,
}) => {
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [thumbFailed, setThumbFailed] = useState(false);

  useEffect(() => {
    setThumbFailed(false);
  }, [thumbUrl]);

  useEffect(() => {
    if (isRenaming && renameInputRef.current) {
      const el = renameInputRef.current;
      el.focus();
      const end = getRenameSelectionEnd(entry.name, entry.isDir);
      el.setSelectionRange(0, end);
    }
  }, [isRenaming, entry.name, entry.isDir]);

  const effectiveIcon = overlay?.iconUrl || iconUrl;
  const showThumb = Boolean(thumbUrl) && !thumbFailed;

  return (
    <div
      className="file-row-track"
      data-entry-path={entry.path}
      style={{
        height: `${rowHeight}px`,
        transform: `translateY(${startY}px)`,
      }}
    >
      <div
        data-selectable-path={entry.path}
        data-drop-dir={entry.isDir ? entry.path : undefined}
        className={`file-row-cells${isSelected ? " selected" : ""}${
          entry.isHidden ? " hidden-file" : ""
        }${isCut ? " cut-item" : ""}`}
        style={{ width: totalColsWidth }}
        onPointerDown={(e) => {
          if (!isRenaming) onRowPointerDragStart(e, entry);
        }}
        onClick={(e) => onRowClick(e, entry, entryIndex)}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (!isRenaming) onRowDoubleClick(entry);
        }}
        onAuxClick={(e) => {
          if (e.button === 1 && (entry.isDir || isZipExt(entry.extension))) {
            e.preventDefault();
            onRowMiddleClick(entry);
          }
        }}
        onContextMenu={(e) => onRowContextMenu(e, entry)}
      >
        {/* 名前 */}
        <div className="cell-name" style={{ width: colWidths.name }}>
          {showThumb ? (
            <span className="thumb-mini-wrap">
              <img
                src={thumbUrl}
                alt=""
                loading="lazy"
                className="thumb-mini-img"
                draggable={false}
                onError={() => setThumbFailed(true)}
              />
              {isVideoExt(entry.extension) && (
                <span className="thumb-mini-play">
                  <Play size={7} fill="currentColor" />
                </span>
              )}
              {overlay?.overlayUrl && (
                <img
                  src={overlay.overlayUrl}
                  alt=""
                  className="icon-overlay-badge small"
                  draggable={false}
                />
              )}
            </span>
          ) : (
            <span className="icon-overlay-wrap small">
              {effectiveIcon ? (
                <img
                  src={effectiveIcon}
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
              {overlay?.overlayUrl && (
                <img
                  src={overlay.overlayUrl}
                  alt=""
                  className="icon-overlay-badge small"
                  draggable={false}
                />
              )}
            </span>
          )}

          {isRenaming ? (
            <input
              ref={renameInputRef}
              className="file-rename-input"
              value={renameDraft}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onChange={(e) => onRenameDraftChange(e.target.value)}
              onBlur={onCommitRename}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  onCommitRename();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  onCancelRename();
                }
              }}
            />
          ) : (
            <span
              className="file-name-text"
              title={subPathLabel ? `${entry.name}\n${subPathLabel}` : entry.name}
            >
              {entry.name}
              {subPathLabel && (
                <span className="search-subpath-hint"> — {subPathLabel}</span>
              )}
            </span>
          )}

          {entry.isCloudOnly && (
            <span title="オンラインのみ" style={{ display: "inline-flex" }}>
              <Cloud size={11} color="#0078d4" style={{ flexShrink: 0 }} />
            </span>
          )}
        </div>

        {/* サイズ + 相対サイズバー */}
        <div
          className="cell-size"
          style={{ width: colWidths.size }}
          title={
            entry.isDir && folderSize
              ? `${formatBytes(
                  folderSize.size
                )} (${folderSize.fileCount.toLocaleString()} ファイル, ${folderSize.dirCount.toLocaleString()} フォルダー)`
              : undefined
          }
        >
          {barPct > 0 && (
            <span
              className={`size-bar-fill${entry.isDir ? " is-dir" : ""}`}
              style={{ width: `${barPct}%` }}
            />
          )}
          <span className="size-text">
            {entry.isDir ? (
              !showFolderSizes ? (
                ""
              ) : folderSize ? (
                formatBytes(folderSize.size)
              ) : isCalculating ? (
                <span className="size-calculating">計算中...</span>
              ) : (
                ""
              )
            ) : (
              formatBytes(entry.size)
            )}
          </span>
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
        <div className="cell-date" style={{ width: colWidths.modified }}>
          {formatDate(entry.modifiedMs)}
        </div>
      </div>

      {/* Empty white space right of columns — double-click navigates up or drag for marquee select */}
      <div className="file-row-empty-space" data-empty-space="1" />
    </div>
  );
};

export const FileDetailsRow = memo(FileDetailsRowInner);
