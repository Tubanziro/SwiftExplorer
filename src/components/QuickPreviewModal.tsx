import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  Camera,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Code2,
  Copy,
  ExternalLink,
  File,
  FileText,
  Folder,
  Maximize2,
  Minimize2,
  Music,
  X,
} from "lucide-react";
import { api } from "../api";
import { useExplorerStore } from "../store/explorerStore";
import type {
  FilePreviewResult,
  ImageMetadataResult,
  ZipEntryInfo,
} from "../types";
import {
  formatBytes,
  formatDate,
  isAudioExt,
  isBrowserImageExt,
  isBrowserVideoExt,
  isImageExt,
  isMarkdownExt,
  isPdfExt,
  isTextPreviewExt,
  isVideoExt,
  isZipExt,
  isZipVirtualPath,
} from "../utils";
import { createPdfBlobUrl, MAX_PDF_PREVIEW_BYTES } from "../utils/pdfPreview";
import { HighlightedCode, MarkdownPreview } from "../utils/previewRenderers";
import { useModalA11y } from "../utils/useModalA11y";

export const QuickPreviewModal: React.FC = () => {
  const quickPreview = useExplorerStore((s) => s.quickPreview);
  const closeQuickPreview = useExplorerStore((s) => s.closeQuickPreview);
  const stepQuickPreview = useExplorerStore((s) => s.stepQuickPreview);
  const setZipViewerPath = useExplorerStore((s) => s.setZipViewerPath);
  const pushToast = useExplorerStore((s) => s.pushToast);

  const [textPreview, setTextPreview] = useState<FilePreviewResult | null>(null);
  const [thumbFallback, setThumbFallback] = useState<string | null>(null);
  const [zipItems, setZipItems] = useState<ZipEntryInfo[] | null>(null);
  const [imgMeta, setImgMeta] = useState<ImageMetadataResult | null>(null);
  const [resolvedRealPath, setResolvedRealPath] = useState<string | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [cloudApprovedPath, setCloudApprovedPath] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [mdRawMode, setMdRawMode] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  // Focusing the first button instead would make Enter press it
  useModalA11y(Boolean(quickPreview), cardRef, undefined, { focusContainer: true });

  const entry = quickPreview ? quickPreview.entries[quickPreview.index] : null;
  // Reading an online-only file downloads it: stepping through a folder must not do that
  const isCloudBlocked = Boolean(entry?.isCloudOnly && cloudApprovedPath !== entry.path);

  const openFile = useCallback(
    (path: string) => {
      api.openPath(path).catch((err) => pushToast(String(err), "error"));
    },
    [pushToast]
  );

  useEffect(() => {
    if (!quickPreview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (
        (e.key === " " || e.key === "Enter") &&
        document.activeElement?.matches(
          "button:focus-visible, a:focus-visible, video:focus-visible, audio:focus-visible"
        )
      ) {
        return; // reached with Tab: the key is meant for that control
      }
      if (e.key === "Escape" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        closeQuickPreview();
      } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        stepQuickPreview(1);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        stepQuickPreview(-1);
      } else if (e.key === "Enter" && entry && !entry.isDir) {
        e.preventDefault();
        const target =
          resolvedRealPath ?? (isZipVirtualPath(entry.path) ? "" : entry.path);
        if (target) openFile(target);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [quickPreview, entry, resolvedRealPath, closeQuickPreview, stepQuickPreview, openFile]);

  useEffect(() => {
    setTextPreview(null);
    setThumbFallback(null);
    setZipItems(null);
    setImgMeta(null);
    setResolvedRealPath(null);
    setPdfUrl(null);
    setZoomed(false);
    setMdRawMode(false);
    // A load that was cancelled leaves this to its successor, which may have nothing to load
    setLoading(false);
    if (!entry || entry.isDir || isCloudBlocked) return;

    let cancelled = false;
    let createdPdfUrl: string | null = null;
    const ext = entry.extension.toLowerCase();

    const loadPreviewForPath = async (realPath: string) => {
      if (cancelled) return;
      setResolvedRealPath(realPath);

      if (isImageExt(ext)) {
        api
          .readImageMetadata(realPath)
          .then((meta) => {
            if (!cancelled && meta) setImgMeta(meta);
          })
          .catch(() => {});
      }

      if (isPdfExt(ext)) {
        if (entry.size > MAX_PDF_PREVIEW_BYTES) {
          setLoading(false);
          return;
        }
        setLoading(true);
        try {
          const url = await createPdfBlobUrl(api.getFileSrc(realPath));
          if (cancelled) {
            if (url) URL.revokeObjectURL(url);
          } else {
            createdPdfUrl = url;
            setPdfUrl(url);
          }
        } catch {
          // shown as "not supported"
        } finally {
          if (!cancelled) setLoading(false);
        }
        return;
      }

      if (isZipExt(ext)) {
        setLoading(true);
        try {
          const items = await api.listZipEntries(realPath);
          if (!cancelled) setZipItems(items);
        } catch {
          // ignore
        } finally {
          if (!cancelled) setLoading(false);
        }
      } else if (
        (isImageExt(ext) && !isBrowserImageExt(ext)) ||
        (isVideoExt(ext) && !isBrowserVideoExt(ext))
      ) {
        setLoading(true);
        try {
          const res = await api.getThumbnails([[realPath, entry.modifiedMs]], 256);
          if (!cancelled && res[realPath]) setThumbFallback(res[realPath]);
        } catch {
          // ignore
        } finally {
          if (!cancelled) setLoading(false);
        }
      } else if (
        !isBrowserImageExt(ext) &&
        !isBrowserVideoExt(ext) &&
        !isAudioExt(ext) &&
        (isTextPreviewExt(ext, entry.name) || entry.size <= 256 * 1024)
      ) {
        setLoading(true);
        try {
          const res = await api.readFilePreview(realPath, 128 * 1024);
          if (!cancelled) setTextPreview(res);
        } catch {
          // ignore
        } finally {
          if (!cancelled) setLoading(false);
        }
      } else {
        // Shown by the browser itself
        setLoading(false);
      }
    };

    if (isZipVirtualPath(entry.path)) {
      setLoading(true);
      api
        .extractZipItemsToTemp([entry.path])
        .then((files) => {
          if (!cancelled && files[0]) {
            void loadPreviewForPath(files[0]);
          } else if (!cancelled) {
            setLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      void loadPreviewForPath(entry.path);
    }

    return () => {
      cancelled = true;
      if (createdPdfUrl) URL.revokeObjectURL(createdPdfUrl);
    };
  }, [entry, isCloudBlocked]);

  if (!quickPreview || !entry) return null;

  const ext = entry.extension.toLowerCase();
  const isMd = isMarkdownExt(ext);
  const isPdf = isPdfExt(ext);
  const effectivePath = resolvedRealPath ?? (isZipVirtualPath(entry.path) ? "" : entry.path);
  const fileUrl = !entry.isDir && !isCloudBlocked && effectivePath ? api.getFileSrc(effectivePath) : "";

  const exifChips: string[] = [];
  if (imgMeta) {
    exifChips.push(`${imgMeta.width} × ${imgMeta.height} (${imgMeta.format})`);
    const cam = [imgMeta.cameraMake, imgMeta.cameraModel].filter(Boolean).join(" ");
    if (cam) exifChips.push(cam);
    if (imgMeta.focalLength) exifChips.push(imgMeta.focalLength);
    if (imgMeta.fNumber) exifChips.push(imgMeta.fNumber);
    if (imgMeta.exposureTime) exifChips.push(imgMeta.exposureTime);
    if (imgMeta.iso) exifChips.push(`ISO ${imgMeta.iso}`);
    if (imgMeta.dateTaken) exifChips.push(imgMeta.dateTaken);
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`クイックプレビュー: ${entry.name}`}
      onMouseDown={closeQuickPreview}
    >
      <div
        ref={cardRef}
        className="modal-card quick-preview-card"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span className="quick-preview-title" title={entry.path}>
              {entry.name}
            </span>
            <span className="quick-preview-meta">
              {quickPreview.index + 1} / {quickPreview.entries.length}
              {!entry.isDir ? ` • ${formatBytes(entry.size)}` : ""}
              {imgMeta ? ` • ${imgMeta.width}×${imgMeta.height}` : ""}
              {entry.modifiedMs ? ` • ${formatDate(entry.modifiedMs)}` : ""}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            {isMd && textPreview?.kind === "text" && (
              <button
                type="button"
                className="btn"
                style={{ height: 24, fontSize: 11, padding: "0 8px" }}
                onClick={() => setMdRawMode((v) => !v)}
              >
                <Code2 size={12} />
                <span>{mdRawMode ? "レンダリング" : "ソース"}</span>
              </button>
            )}
            {isBrowserImageExt(ext) && (
              <button
                type="button"
                className="nav-ghost-btn"
                title={zoomed ? "画面に合わせる" : "原寸表示"}
                onClick={() => setZoomed((v) => !v)}
              >
                {zoomed ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            )}
            <button
              type="button"
              className="nav-ghost-btn"
              title="パスをコピー"
              onClick={() => {
                navigator.clipboard.writeText(entry.path).catch(() => {});
                pushToast("パスをコピーしました", "info");
              }}
            >
              <Copy size={14} />
            </button>
            {!entry.isDir && effectivePath && (
              <button
                type="button"
                className="nav-ghost-btn"
                title="既定のアプリで開く (Enter)"
                onClick={() => openFile(effectivePath)}
              >
                <ExternalLink size={14} />
              </button>
            )}
            <button
              type="button"
              className="nav-ghost-btn"
              title="閉じる (Space / Esc)"
              onClick={closeQuickPreview}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="quick-preview-stage">
          {quickPreview.entries.length > 1 && (
            <button
              type="button"
              className="quick-preview-nav prev"
              title="前の項目 (←)"
              onClick={() => stepQuickPreview(-1)}
            >
              <ChevronLeft size={20} />
            </button>
          )}

          <div className="quick-preview-content">
            {entry.isDir ? (
              <div className="quick-preview-empty">
                <Folder size={52} color="#e5a93c" />
                <div style={{ fontWeight: 600 }}>{entry.name}</div>
                <div className="quick-preview-sub">{entry.path}</div>
              </div>
            ) : isCloudBlocked ? (
              <div className="quick-preview-empty">
                <Cloud size={48} color="var(--accent)" />
                <div style={{ fontWeight: 600 }}>{entry.name}</div>
                <div className="quick-preview-sub">
                  オンラインのみのファイルです。プレビューするとダウンロードされます（
                  {formatBytes(entry.size)}）
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setCloudApprovedPath(entry.path)}
                >
                  クラウドから読み込む
                </button>
              </div>
            ) : isPdf && pdfUrl ? (
              <iframe
                key={pdfUrl}
                src={pdfUrl}
                title={entry.name}
                className="quick-preview-pdf"
              />
            ) : isBrowserImageExt(ext) && fileUrl ? (
              <div className="quick-preview-img-col">
                <div className={`quick-preview-img-wrap${zoomed ? " zoomed" : ""}`}>
                  <img
                    src={fileUrl}
                    alt={entry.name}
                    className={`quick-preview-img${zoomed ? " zoomed" : ""}`}
                    onClick={() => setZoomed((v) => !v)}
                  />
                </div>
                {exifChips.length > 0 && (
                  <div className="quick-preview-exif-bar">
                    <Camera size={12} color="var(--accent)" style={{ flexShrink: 0 }} />
                    {exifChips.map((chip, idx) => (
                      <span key={idx} className="exif-chip">
                        {chip}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : isBrowserVideoExt(ext) && fileUrl ? (
              <video
                key={effectivePath}
                src={fileUrl}
                controls
                autoPlay
                className="quick-preview-video"
              />
            ) : isAudioExt(ext) && fileUrl ? (
              <div className="quick-preview-audio-box">
                <Music size={48} color="var(--accent)" />
                <div style={{ fontWeight: 600 }}>{entry.name}</div>
                <audio key={effectivePath} src={fileUrl} controls autoPlay style={{ width: 360 }} />
              </div>
            ) : isZipExt(ext) && zipItems ? (
              <div className="quick-preview-zip">
                <div className="quick-preview-zip-bar">
                  <span>
                    <Archive size={14} style={{ verticalAlign: "-2px", marginRight: 5 }} />
                    ZIP アーカイブ ({zipItems.length} 件)
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ height: 24, fontSize: 11.5 }}
                    onClick={() => {
                      const p = entry.path;
                      closeQuickPreview();
                      setZipViewerPath(p);
                    }}
                  >
                    詳細表示 / 展開...
                  </button>
                </div>
                <div className="quick-preview-zip-list">
                  {zipItems.slice(0, 120).map((zi, i) => (
                    <div key={`${zi.name}-${i}`} className="quick-preview-zip-row">
                      <span className="truncate">{zi.name}</span>
                      <span style={{ color: "var(--text-muted)", flexShrink: 0 }}>
                        {zi.isDir ? "フォルダー" : formatBytes(zi.size)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : thumbFallback ? (
              <div className="quick-preview-img-col">
                <div className="quick-preview-img-wrap">
                  <img src={thumbFallback} alt={entry.name} className="quick-preview-img" />
                </div>
                {exifChips.length > 0 && (
                  <div className="quick-preview-exif-bar">
                    <Camera size={12} color="var(--accent)" style={{ flexShrink: 0 }} />
                    {exifChips.map((chip, idx) => (
                      <span key={idx} className="exif-chip">
                        {chip}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : loading ? (
              <div className="quick-preview-empty">読み込み中...</div>
            ) : textPreview?.kind === "text" && textPreview.text != null ? (
              <div className="quick-preview-text-wrap">
                <div className="quick-preview-text-meta">
                  <FileText size={13} />
                  <span>
                    {textPreview.lineCount.toLocaleString()} 行
                    {textPreview.truncated ? "（先頭 128 KB のみ表示）" : ""}
                  </span>
                </div>
                {isMd && !mdRawMode ? (
                  <MarkdownPreview text={textPreview.text} />
                ) : (
                  <HighlightedCode text={textPreview.text} ext={ext} />
                )}
              </div>
            ) : (
              <div className="quick-preview-empty">
                <File size={48} color="var(--text-muted)" />
                <div style={{ fontWeight: 600 }}>{entry.name}</div>
                <div className="quick-preview-sub">
                  {isPdf && entry.size > MAX_PDF_PREVIEW_BYTES
                    ? "ファイルが大きいためプレビューできません"
                    : isPdf
                      ? "PDF として読み込めませんでした"
                      : "このファイル形式はプレビューに対応していません"}
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!effectivePath}
                  onClick={() => effectivePath && openFile(effectivePath)}
                >
                  既定のアプリで開く
                </button>
              </div>
            )}
          </div>

          {quickPreview.entries.length > 1 && (
            <button
              type="button"
              className="quick-preview-nav next"
              title="次の項目 (→)"
              onClick={() => stepQuickPreview(1)}
            >
              <ChevronRight size={20} />
            </button>
          )}
        </div>

        <div className="quick-preview-footer">
          <span>← → で前後の項目へ • Space / Esc で閉じる • Enter で開く</span>
        </div>
      </div>
    </div>
  );
};
