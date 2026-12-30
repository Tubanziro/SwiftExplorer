import React from "react";
import { useExplorerStore } from "../store/explorerStore";
import { formatBytes } from "../utils";

const SplitIcon1 = () => (
  <svg width="16" height="14" viewBox="0 0 16 14" fill="none">
    <rect x="1" y="1" width="14" height="12" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

const SplitIcon2H = () => (
  <svg width="16" height="14" viewBox="0 0 16 14" fill="none">
    <rect x="1" y="1" width="14" height="12" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
    <line x1="8" y1="1.5" x2="8" y2="12.5" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

const SplitIcon2V = () => (
  <svg width="16" height="14" viewBox="0 0 16 14" fill="none">
    <rect x="1" y="1" width="14" height="12" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
    <line x1="1.5" y1="7" x2="14.5" y2="7" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

const SplitIcon4 = () => (
  <svg width="16" height="14" viewBox="0 0 16 14" fill="none">
    <rect x="1" y="1" width="14" height="12" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
    <line x1="8" y1="1.5" x2="8" y2="12.5" stroke="currentColor" strokeWidth="1.5" />
    <line x1="1.5" y1="7" x2="14.5" y2="7" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

export const FooterBar: React.FC = () => {
  const layout = useExplorerStore((s) => s.layout);
  const setLayout = useExplorerStore((s) => s.setLayout);
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const paneStatuses = useExplorerStore((s) => s.paneStatuses);

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const status = paneStatuses[activeGroup.activePaneId];

  return (
    <footer className="window-footer">
      <div className="footer-left">
        {status && (
          <>
            <span>{status.totalItems.toLocaleString()} 個の項目</span>
            {status.selectedCount > 0 && (
              <>
                <span className="footer-sep" />
                <span>
                  {status.selectedCount.toLocaleString()} 個の項目を選択
                  {status.selectedBytes > 0
                    ? ` (${formatBytes(status.selectedBytes)})`
                    : ""}
                </span>
              </>
            )}
            {status.calculatingCount > 0 && (
              <>
                <span className="footer-sep" />
                <span>フォルダーサイズ計算中 (残 {status.calculatingCount})</span>
              </>
            )}
          </>
        )}
      </div>

      {/* Clear, high-contrast split layout icons */}
      <div className="footer-splits" title="画面分割レイアウト (Ctrl+1〜4)">
        <button
          type="button"
          className={`footer-split-btn${layout === "1" ? " active" : ""}`}
          title="1画面 (Ctrl+1)"
          onClick={() => setLayout("1")}
        >
          <SplitIcon1 />
        </button>
        <button
          type="button"
          className={`footer-split-btn${layout === "2h" ? " active" : ""}`}
          title="左右2分割 (Ctrl+2)"
          onClick={() => setLayout("2h")}
        >
          <SplitIcon2H />
        </button>
        <button
          type="button"
          className={`footer-split-btn${layout === "2v" ? " active" : ""}`}
          title="上下2分割 (Ctrl+3)"
          onClick={() => setLayout("2v")}
        >
          <SplitIcon2V />
        </button>
        <button
          type="button"
          className={`footer-split-btn${layout === "4" ? " active" : ""}`}
          title="4分割 (Ctrl+4)"
          onClick={() => setLayout("4")}
        >
          <SplitIcon4 />
        </button>
      </div>
    </footer>
  );
};
