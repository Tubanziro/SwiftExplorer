import React, { memo, useEffect, useRef, useState } from "react";
import { Folder, Play } from "lucide-react";
import type {
  FileEntry,
  FolderSizeSummary,
  ItemOverlayResult,
  ViewMode,
} from "../../types";
import {
  formatBytes,
  getRenameSelectionEnd,
  isVideoExt,
  isZipExt,
} from "../../utils";

interface FileGridTileProps {
  entry: FileEntry;
  entryIndex: number;
  viewMode: ViewMode;
  tileWidth: number;
  isSelected: boolean;
  isCut: boolean;
  isRenaming: boolean;
  renameDraft: string;
  onRenameDraftChange: (v: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  iconUrl?: string | null;
  thumbUrl?: string;
  overlay?: ItemOverlayResult;
  showFolderSizes: boolean;
  folderSize?: FolderSizeSummary;
  onTileClick: (e: React.MouseEvent, entry: FileEntry, index: number) => void;
  onTileDoubleClick: (entry: FileEntry) => void;
  onTileMiddleClick: (entry: FileEntry) => void;
  onTileContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
  onTilePointerDragStart: (e: React.PointerEvent, entry: FileEntry) => void;
}

const FileGridTileInner: React.FC<FileGridTileProps> = ({
  entry,
  entryIndex,
  viewMode,
  tileWidth,
  isSelected,
  isCut,
  isRenaming,
  renameDraft,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  iconUrl,
  thumbUrl,
  overlay,
  showFolderSizes,
  folderSize,
  onTileClick,
  onTileDoubleClick,
  onTileMiddleClick,
  onTileContextMenu,
  onTilePointerDragStart,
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

  const imgSize = viewMode === "large" ? 48 : 32;
  const isVid = !entry.isDir && isVideoExt(entry.extension);
  const effectiveIcon = overlay?.iconUrl || iconUrl;
  const showThumb = Boolean(thumbUrl) && !thumbFailed;

  return (
    <div
      data-selectable-path={entry.path}
      data-drop-dir={entry.isDir ? entry.path : undefined}
      className={`icon-tile${isSelected ? " selected" : ""}${
        entry.isHidden ? " hidden-file" : ""
      }${isCut ? " cut-item" : ""}`}
      style={{ width: tileWidth }}
      title={entry.name}
      onPointerDown={(e) => {
        if (!isRenaming) onTilePointerDragStart(e, entry);
      }}
      onClick={(e) => onTileClick(e, entry, entryIndex)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!isRenaming) onTileDoubleClick(entry);
      }}
      onAuxClick={(e) => {
        if (e.button === 1 && (entry.isDir || isZipExt(entry.extension))) {
          e.preventDefault();
          onTileMiddleClick(entry);
        }
      }}
      onContextMenu={(e) => onTileContextMenu(e, entry)}
    >
      {showThumb ? (
        <div
          className={`thumb-tile-frame ${
            viewMode === "large" ? "large" : "medium"
          }`}
        >
          <img
            src={thumbUrl}
            alt=""
            loading="lazy"
            className="thumb-tile-img"
            draggable={false}
            onError={() => setThumbFailed(true)}
          />
          {isVid && (
            <span className="thumb-video-badge">
              <Play size={10} fill="currentColor" />
            </span>
          )}
          {overlay?.overlayUrl && (
            <img
              src={overlay.overlayUrl}
              alt=""
              className="icon-overlay-badge thumb"
              draggable={false}
            />
          )}
        </div>
      ) : (
        <div
          className={`thumb-tile-icon-box ${
            viewMode === "large" ? "large" : "medium"
          }`}
        >
          <span
            className="icon-overlay-wrap"
            style={{ width: imgSize, height: imgSize }}
          >
            {effectiveIcon ? (
              <img
                src={effectiveIcon}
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
            {overlay?.overlayUrl && (
              <img
                src={overlay.overlayUrl}
                alt=""
                className="icon-overlay-badge large"
                draggable={false}
              />
            )}
          </span>
        </div>
      )}

      {isRenaming ? (
        <input
          ref={renameInputRef}
          className="file-rename-input tile-rename-input"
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
        <span className="icon-tile-label">{entry.name}</span>
      )}

      {entry.isDir && showFolderSizes && folderSize && (
        <span className="icon-tile-sub">{formatBytes(folderSize.size)}</span>
      )}
    </div>
  );
};

export const FileGridTile = memo(FileGridTileInner);
