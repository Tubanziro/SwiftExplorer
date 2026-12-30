import React, { useEffect, useState } from "react";
import {
  Archive,
  Copy,
  ExternalLink,
  Eye,
  File,
  Folder,
  FolderOpen,
  Info,
  Layers,
  Play,
  Terminal,
} from "lucide-react";
import { api } from "../api";
import { useExplorerStore } from "../store/explorerStore";
import type { FilePreviewResult, ImageMetadataResult } from "../types";
import {
  formatBytes,
  formatDate,
  isAudioExt,
  isBrowserImageExt,
  isBrowserVideoExt,
  isImageExt,
  isPcPath,
  isTextPreviewExt,
  isThumbnailMediaExt,
  isVideoExt,
  isZipExt,
  isZipVirtualPath,
  normalizePathKey,
} from "../utils";

export const DetailsPanel: React.FC = () => {
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const paneSelectionDetails = useExplorerStore((s) => s.paneSelectionDetails);
  const paneStatuses = useExplorerStore((s) => s.paneStatuses);
  const shellTypes = useExplorerStore((s) => s.shellTypes);
  const dispatchPaneCommand = useExplorerStore((s) => s.dispatchPaneCommand);
  const setZipViewerPath = useExplorerStore((s) => s.setZipViewerPath);
  const pushToast = useExplorerStore((s) => s.pushToast);

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const activePane =
    activeGroup.panes.find((p) => p.id === activeGroup.activePaneId) ??
    activeGroup.panes[0];
  const activeTab =
    activePane.tabs.find((t) => t.id === activePane.activeTabId) ??
    activePane.tabs[0];

  const detail = paneSelectionDetails[activePane.id];
  const status = paneStatuses[activePane.id];
  const selected = detail?.entries ?? [];
  const folderSizes = detail?.folderSizes ?? {};

  const singleEntry = selected.length === 1 ? selected[0] : null;
  const [previewThumb, setPreviewThumb] = useState<string | null>(null);
  const [textSnippet, setTextSnippet] = useState<FilePreviewResult | null>(null);
  const [imgMeta, setImgMeta] = useState<ImageMetadataResult | null>(null);
  const [resolvedPath, setResolvedPath] = useState<string | null>(null);
  const [cloudApprovedPath, setCloudApprovedPath] = useState<string | null>(null);

  // Lets the pane do it: it knows the order in which the items are shown
  const previewSelected = () => dispatchPaneCommand("quickPreview", activePane.id);

  const shellAction = (action: (path: string) => Promise<void>, path: string) => {
    action(path).catch((err) => pushToast(String(err), "error"));
  };
  // Windows knows neither the drive list nor the inside of a ZIP as a location
  const isShellPath = (p: string) => !isPcPath(p) && !isZipVirtualPath(p);

  useEffect(() => {
    setPreviewThumb(null);
    setTextSnippet(null);
    setImgMeta(null);
    setResolvedPath(null);
    if (!singleEntry || singleEntry.isDir) return;
    // Prevent accidental OneDrive / cloud placeholder hydration when moving selection
    if (singleEntry.isCloudOnly && cloudApprovedPath !== singleEntry.path) {
      return;
    }

    let cancelled = false;
    const ext = singleEntry.extension.toLowerCase();

    const loadForPath = (realPath: string) => {
      if (cancelled) return;
      setResolvedPath(realPath);
      if (isImageExt(ext)) {
        api
          .readImageMetadata(realPath)
          .then((meta) => {
            if (!cancelled && meta) setImgMeta(meta);
          })
          .catch(() => {});
      }
      if (isThumbnailMediaExt(ext) && !isBrowserImageExt(ext)) {
        api
          .getThumbnails([[realPath, singleEntry.modifiedMs]], 220)
          .then((res) => {
            if (!cancelled && res[realPath]) {
              setPreviewThumb(res[realPath]);
            }
          })
          .catch(() => {});
      } else if (isTextPreviewExt(ext, singleEntry.name)) {
        api
          .readFilePreview(realPath, 12 * 1024)
          .then((res) => {
            if (!cancelled && res.kind === "text") {
              setTextSnippet(res);
            }
          })
          .catch(() => {});
      }
    };

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      if (isZipVirtualPath(singleEntry.path)) {
        api
          .extractZipItemsToTemp([singleEntry.path])
          .then((files) => {
            if (!cancelled && files[0]) loadForPath(files[0]);
          })
          .catch(() => {});
      } else {
        loadForPath(singleEntry.path);
      }
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [singleEntry, cloudApprovedPath]);

  const copyPath = (p: string) => {
    navigator.clipboard
      .writeText(p)
      .then(() => pushToast("パスをコピーしました", "info"))
      .catch(() => {});
  };

  if (selected.length > 1) {
    let dirCount = 0;
    let fileCount = 0;
    let totalBytes = 0;
    for (const e of selected) {
      if (e.isDir) {
        dirCount++;
        totalBytes += folderSizes[normalizePathKey(e.path)]?.size ?? 0;
      } else {
        fileCount++;
        totalBytes += e.size;
      }
    }

    return (
      <aside className="details-panel">
        <div className="details-hero">
          <div className="details-hero-icon">
            <Layers size={26} color="var(--accent)" strokeWidth={1.6} />
          </div>
          <div className="details-hero-name">
            {selected.length.toLocaleString()} 個の項目を選択中
          </div>
          <div className="details-hero-type">
            フォルダー {dirCount} 件・ファイル {fileCount} 件
          </div>
        </div>

        <div className="details-section">
          <div className="details-section-title">合計情報</div>
          <div className="details-kv">
            <span className="details-k">合計サイズ</span>
            <span className="details-v">{formatBytes(totalBytes)}</span>
          </div>
          <div className="details-kv">
            <span className="details-k">フォルダー</span>
            <span className="details-v">{dirCount.toLocaleString()}</span>
          </div>
          <div className="details-kv">
            <span className="details-k">ファイル</span>
            <span className="details-v">{fileCount.toLocaleString()}</span>
          </div>
        </div>

        <div className="details-actions-grid">
          <button
            type="button"
            className="details-action-btn"
            onClick={() => copyPath(selected.map((e) => e.path).join("\n"))}
          >
            <Copy size={13} />
            <span>全パスコピー</span>
          </button>
          <button
            type="button"
            className="details-action-btn"
            disabled={!isShellPath(activeTab.path)}
            onClick={() => shellAction(api.openTerminal, activeTab.path)}
          >
            <Terminal size={13} />
            <span>ターミナル</span>
          </button>
        </div>
      </aside>
    );
  }

  if (selected.length === 1) {
    const entry = selected[0];
    const ext = entry.extension.toLowerCase();
    const isCloudBlocked = entry.isCloudOnly && cloudApprovedPath !== entry.path;
    const effectivePath =
      resolvedPath ?? (isZipVirtualPath(entry.path) ? "" : entry.path);
    const fileUrl =
      !entry.isDir && !isCloudBlocked && effectivePath ? api.getFileSrc(effectivePath) : "";
    const typeInfo = entry.isDir
      ? shellTypes["__dir__"]
      : shellTypes[entry.extension] ?? shellTypes["__file__"];
    const iconUrl = typeInfo?.largeIcon ?? typeInfo?.smallIcon;
    const typeLabel =
      typeInfo?.typeName ||
      (entry.isDir
        ? "ファイル フォルダー"
        : entry.extension
        ? `${entry.extension.toUpperCase()} ファイル`
        : "ファイル");
    const fsize = entry.isDir
      ? folderSizes[normalizePathKey(entry.path)]
      : undefined;

    const badges: string[] = [];
    if (entry.isHidden) badges.push("隠し項目");
    if (entry.isSystem) badges.push("システム");
    if (entry.isSymlink) badges.push("リンク");
    if (entry.isCloudOnly) badges.push("オンラインのみ");

    return (
      <aside className="details-panel">
        <div className="details-hero">
          {isCloudBlocked ? (
            <div className="details-cloud-guard">
              <div className="details-hero-icon">
                {iconUrl ? (
                  <img src={iconUrl} alt="" width={36} height={36} draggable={false} />
                ) : (
                  <File size={28} color="var(--text-muted)" />
                )}
              </div>
              <button
                type="button"
                className="details-action-btn"
                onClick={() => setCloudApprovedPath(entry.path)}
              >
                <Eye size={13} />
                <span>クラウドから読み込んでプレビュー</span>
              </button>
            </div>
          ) : !entry.isDir && isBrowserImageExt(ext) && fileUrl ? (
            <div
              className="details-preview-frame"
              style={{ cursor: "pointer" }}
              title="クリックで拡大プレビュー (Space)"
              onClick={previewSelected}
            >
              <img
                src={fileUrl}
                alt={entry.name}
                className="details-preview-img"
                draggable={false}
              />
            </div>
          ) : !entry.isDir && isBrowserVideoExt(ext) && fileUrl ? (
            <div className="details-preview-frame">
              <video
                key={effectivePath}
                src={fileUrl}
                controls
                muted
                className="details-preview-img"
              />
            </div>
          ) : !entry.isDir && isAudioExt(ext) && fileUrl ? (
            <div style={{ width: "100%", padding: "4px 0" }}>
              <audio key={effectivePath} src={fileUrl} controls style={{ width: "100%", height: 32 }} />
            </div>
          ) : previewThumb ? (
            <div
              className="details-preview-frame"
              style={{ cursor: "pointer" }}
              onClick={previewSelected}
            >
              <img
                src={previewThumb}
                alt={entry.name}
                className="details-preview-img"
                draggable={false}
              />
              {isVideoExt(entry.extension) && (
                <span className="thumb-video-badge">
                  <Play size={11} fill="currentColor" />
                </span>
              )}
            </div>
          ) : (
            <div className="details-hero-icon">
              {iconUrl ? (
                <img src={iconUrl} alt="" width={36} height={36} draggable={false} />
              ) : entry.isDir ? (
                <Folder size={30} color="#e5a93c" />
              ) : (
                <File size={28} color="var(--text-muted)" />
              )}
            </div>
          )}
          <div className="details-hero-name">{entry.name}</div>
          <div className="details-hero-type">{typeLabel}</div>
          {badges.length > 0 && (
            <div className="details-badges">
              {badges.map((b) => (
                <span key={b} className="details-badge">
                  {b}
                </span>
              ))}
            </div>
          )}
        </div>

        {textSnippet?.text != null && (
          <div className="details-section">
            <div className="details-section-title">
              テキストプレビュー ({textSnippet.lineCount} 行)
            </div>
            <pre
              className="details-code-snippet"
              onClick={previewSelected}
              title="クリックで拡大プレビュー (Space)"
            >
              {textSnippet.text.slice(0, 1400)}
            </pre>
          </div>
        )}

        <div className="details-section">
          <div className="details-section-title">詳細情報</div>
          <div className="details-kv">
            <span className="details-k">サイズ</span>
            <span className="details-v">
              {entry.isDir
                ? fsize
                  ? formatBytes(fsize.size)
                  : "計算中 / 未取得"
                : formatBytes(entry.size)}
            </span>
          </div>
          {entry.isDir && fsize && (
            <div className="details-kv">
              <span className="details-k">内容</span>
              <span className="details-v">
                {fsize.fileCount.toLocaleString()} ファイル /{" "}
                {fsize.dirCount.toLocaleString()} フォルダ
              </span>
            </div>
          )}
          <div className="details-kv">
            <span className="details-k">更新日時</span>
            <span className="details-v">{formatDate(entry.modifiedMs) || "—"}</span>
          </div>
          <div className="details-kv">
            <span className="details-k">作成日時</span>
            <span className="details-v">{formatDate(entry.createdMs) || "—"}</span>
          </div>
        </div>

        {imgMeta && (
          <div className="details-section">
            <div className="details-section-title">画像 / EXIF 情報</div>
            <div className="details-kv">
              <span className="details-k">解像度</span>
              <span className="details-v">
                {imgMeta.width} × {imgMeta.height} ({imgMeta.format})
              </span>
            </div>
            {(imgMeta.cameraMake || imgMeta.cameraModel) && (
              <div className="details-kv">
                <span className="details-k">カメラ</span>
                <span className="details-v">
                  {[imgMeta.cameraMake, imgMeta.cameraModel].filter(Boolean).join(" ")}
                </span>
              </div>
            )}
            {imgMeta.dateTaken && (
              <div className="details-kv">
                <span className="details-k">撮影日時</span>
                <span className="details-v">{imgMeta.dateTaken}</span>
              </div>
            )}
            {(imgMeta.fNumber || imgMeta.exposureTime || imgMeta.iso || imgMeta.focalLength) && (
              <div className="details-kv">
                <span className="details-k">撮影条件</span>
                <span className="details-v">
                  {[
                    imgMeta.focalLength,
                    imgMeta.fNumber,
                    imgMeta.exposureTime,
                    imgMeta.iso ? `ISO ${imgMeta.iso}` : null,
                  ]
                    .filter(Boolean)
                    .join(" / ")}
                </span>
              </div>
            )}
          </div>
        )}

        <div className="details-section">
          <div className="details-section-title">場所（クリックでコピー）</div>
          <div
            className="details-path-box"
            title="クリックしてフルパスをコピー"
            onClick={() => copyPath(entry.path)}
          >
            {entry.path}
          </div>
        </div>

        <div className="details-actions-grid">
          <button
            type="button"
            className="details-action-btn"
            onClick={previewSelected}
          >
            <Eye size={13} />
            <span>プレビュー</span>
          </button>
          {!entry.isDir && isZipExt(ext) ? (
            <button
              type="button"
              className="details-action-btn"
              onClick={() => setZipViewerPath(entry.path)}
            >
              <Archive size={13} />
              <span>ZIP 中身</span>
            </button>
          ) : (
            <button
              type="button"
              className="details-action-btn"
              onClick={() => {
                if (effectivePath) shellAction(api.openPath, effectivePath);
              }}
            >
              <FolderOpen size={13} />
              <span>開く</span>
            </button>
          )}
          <button
            type="button"
            className="details-action-btn"
            disabled={!isShellPath(entry.isDir ? entry.path : activeTab.path)}
            onClick={() =>
              shellAction(api.openTerminal, entry.isDir ? entry.path : activeTab.path)
            }
          >
            <Terminal size={13} />
            <span>ターミナル</span>
          </button>
          <button
            type="button"
            className="details-action-btn"
            disabled={!isShellPath(entry.path)}
            onClick={() => shellAction(api.openInWindowsExplorer, entry.path)}
          >
            <ExternalLink size={13} />
            <span>Explorer</span>
          </button>
          <button
            type="button"
            className="details-action-btn"
            disabled={!isShellPath(entry.path)}
            onClick={() => shellAction(api.showProperties, entry.path)}
          >
            <Info size={13} />
            <span>プロパティ</span>
          </button>
        </div>
      </aside>
    );
  }

  const folderIcon =
    shellTypes["__dir__"]?.largeIcon ?? shellTypes["__dir__"]?.smallIcon;
  return (
    <aside className="details-panel">
      <div className="details-hero">
        <div className="details-hero-icon">
          {folderIcon ? (
            <img src={folderIcon} alt="" width={36} height={36} draggable={false} />
          ) : (
            <Folder size={30} color="#e5a93c" />
          )}
        </div>
        <div className="details-hero-name">{activeTab.title}</div>
        <div className="details-hero-type">現在のフォルダー</div>
      </div>

      <div className="details-section">
        <div className="details-section-title">概要</div>
        <div className="details-kv">
          <span className="details-k">表示項目数</span>
          <span className="details-v">
            {(status?.totalItems ?? 0).toLocaleString()} 件
          </span>
        </div>
        <div className="details-kv">
          <span className="details-k">履歴数</span>
          <span className="details-v">
            {activeTab.historyIndex + 1} / {activeTab.history.length}
          </span>
        </div>
      </div>

      <div className="details-section">
        <div className="details-section-title">パス（クリックでコピー）</div>
        <div
          className="details-path-box"
          title="クリックしてパスをコピー"
          onClick={() => copyPath(activeTab.path)}
        >
          {activeTab.path}
        </div>
      </div>

      <div className="details-actions-grid">
        <button
          type="button"
          className="details-action-btn"
          disabled={!isShellPath(activeTab.path)}
          onClick={() => shellAction(api.openTerminal, activeTab.path)}
        >
          <Terminal size={13} />
          <span>ターミナル</span>
        </button>
        <button
          type="button"
          className="details-action-btn"
          disabled={!isShellPath(activeTab.path)}
          onClick={() => shellAction(api.openInWindowsExplorer, activeTab.path)}
        >
          <ExternalLink size={13} />
          <span>Explorer</span>
        </button>
      </div>
    </aside>
  );
};
