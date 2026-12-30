import React from "react";
import { Columns2, Grid2x2, Rows2, Square } from "lucide-react";
import { useExplorerStore } from "../store/explorerStore";
import { formatBytes } from "../utils";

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

      {/* Annotation 2: Thin footer split controls (1 / 2H / 2V / 4) */}
      <div className="footer-splits" title="画面分割レイアウト (Ctrl+1〜4)">
        <button
          type="button"
          className={`footer-split-btn${layout === "1" ? " active" : ""}`}
          title="1画面 (Ctrl+1)"
          onClick={() => setLayout("1")}
        >
          <Square size={12} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          className={`footer-split-btn${layout === "2h" ? " active" : ""}`}
          title="左右2分割 (Ctrl+2)"
          onClick={() => setLayout("2h")}
        >
          <Columns2 size={13} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          className={`footer-split-btn${layout === "2v" ? " active" : ""}`}
          title="上下2分割 (Ctrl+3)"
          onClick={() => setLayout("2v")}
        >
          <Rows2 size={13} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          className={`footer-split-btn${layout === "4" ? " active" : ""}`}
          title="4分割 (Ctrl+4)"
          onClick={() => setLayout("4")}
        >
          <Grid2x2 size={13} strokeWidth={1.7} />
        </button>
      </div>
    </footer>
  );
};
