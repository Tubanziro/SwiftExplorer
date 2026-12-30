import React from "react";
import { CheckCircle2, Clock, Loader2, Pause, Play, X, XCircle } from "lucide-react";
import { api } from "../api";
import { useExplorerStore } from "../store/explorerStore";
import { formatBytes, formatSpeed } from "../utils";

export const TransferProgressOverlay: React.FC = () => {
  const transferJobs = useExplorerStore((s) => s.transferJobs);
  const dismissTransferJob = useExplorerStore((s) => s.dismissTransferJob);

  const jobs = Object.values(transferJobs);
  if (jobs.length === 0) return null;

  return (
    <div className="transfer-stack">
      {jobs.map((job) => {
        const pct =
          job.totalBytes > 0
            ? Math.min(100, Math.round((job.doneBytes / job.totalBytes) * 100))
            : job.totalFiles > 0
            ? Math.min(100, Math.round((job.doneFiles / job.totalFiles) * 100))
            : 0;
        const verb = job.isMove ? "移動中" : "コピー中";
        const isActive =
          job.status === "running" ||
          job.status === "paused" ||
          job.status === "queued";

        return (
          <div key={job.jobId} className={`transfer-card ${job.status}`}>
            <div className="transfer-card-hdr">
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  minWidth: 0,
                }}
              >
                {job.status === "running" ? (
                  <Loader2 size={13} className="footer-spin" color="var(--accent)" />
                ) : job.status === "queued" ? (
                  <Clock size={13} color="var(--text-muted)" />
                ) : job.status === "paused" ? (
                  <Pause size={13} color="var(--warning)" />
                ) : job.status === "done" ? (
                  <CheckCircle2 size={13} color="var(--success)" />
                ) : (
                  <XCircle size={13} color="var(--danger)" />
                )}
                <span className="truncate" style={{ fontWeight: 600 }}>
                  {job.status === "running"
                    ? `${verb}: ${job.currentFile}`
                    : job.status === "queued"
                    ? `キュー待機中 (${job.totalFiles} 件)`
                    : job.status === "paused"
                    ? `一時停止中: ${job.currentFile}`
                    : job.status === "done"
                    ? `${job.isMove ? "移動" : "コピー"}完了`
                    : job.status === "cancelled"
                    ? "キャンセルされました"
                    : "エラー"}
                </span>
              </span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                {job.status === "running" && (
                  <button
                    type="button"
                    className="nav-ghost-btn"
                    style={{ width: 22, height: 22 }}
                    title="一時停止"
                    onClick={() => api.pauseFileTransfer(job.jobId).catch(() => {})}
                  >
                    <Pause size={12} />
                  </button>
                )}
                {job.status === "paused" && (
                  <button
                    type="button"
                    className="nav-ghost-btn"
                    style={{ width: 22, height: 22 }}
                    title="再開"
                    onClick={() => api.resumeFileTransfer(job.jobId).catch(() => {})}
                  >
                    <Play size={12} />
                  </button>
                )}
                {isActive ? (
                  <button
                    type="button"
                    className="nav-ghost-btn"
                    style={{ width: 22, height: 22 }}
                    title="キャンセル"
                    onClick={() => api.cancelFileTransfer(job.jobId).catch(() => {})}
                  >
                    <X size={13} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="nav-ghost-btn"
                    style={{ width: 22, height: 22 }}
                    onClick={() => dismissTransferJob(job.jobId)}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>

            <div className="transfer-bar-track">
              <div
                className={`transfer-bar-fill ${job.status}`}
                style={{ width: `${job.status === "done" ? 100 : pct}%` }}
              />
            </div>

            <div className="transfer-card-meta">
              <span>
                {job.doneFiles.toLocaleString()} / {job.totalFiles.toLocaleString()} 件
                {job.totalBytes > 0
                  ? ` (${formatBytes(job.doneBytes)} / ${formatBytes(job.totalBytes)})`
                  : ""}
              </span>
              <span>
                {job.status === "running"
                  ? formatSpeed(job.speedBps)
                  : job.status === "queued"
                  ? "待機"
                  : job.status === "paused"
                  ? `一時停止 (${pct}%)`
                  : `${pct}%`}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
};
