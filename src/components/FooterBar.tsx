import React from "react";
import { LayoutGrid, List, Loader2, SquareStack } from "lucide-react";
import { useExplorerStore } from "../store/explorerStore";
import { formatBytes } from "../utils";

const SplitIcon1 = () => (
  <svg width="15" height="13" viewBox="0 0 16 14" fill="none">
    <rect x="1" y="1" width="14" height="12" rx="1.8" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

const SplitIcon2H = () => (
  <svg width="15" height="13" viewBox="0 0 16 14" fill="none">
    <rect x="1" y="1" width="14" height="12" rx="1.8" stroke="currentColor" strokeWidth="1.5" />
    <line x1="8" y1="1.5" x2="8" y2="12.5" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

const SplitIcon2V = () => (
  <svg width="15" height="13" viewBox="0 0 16 14" fill="none">
    <rect x="1" y="1" width="14" height="12" rx="1.8" stroke="currentColor" strokeWidth="1.5" />
    <line x1="1.5" y1="7" x2="14.5" y2="7" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

const SplitIcon4 = () => (
  <svg width="15" height="13" viewBox="0 0 16 14" fill="none">
    <rect x="1" y="1" width="14" height="12" rx="1.8" stroke="currentColor" strokeWidth="1.5" />
    <line x1="8" y1="1.5" x2="8" y2="12.5" stroke="currentColor" strokeWidth="1.5" />
    <line x1="1.5" y1="7" x2="14.5" y2="7" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

export const FooterBar: React.FC = () => {
  const layout = useExplorerStore((s) => s.layout);
  const setLayout = useExplorerStore((s) => s.setLayout);
  const setTabViewMode = useExplorerStore((s) => s.setTabViewMode);
  const tabGroups = useExplorerStore((s) => s.tabGroups);
  const activeGroupId = useExplorerStore((s) => s.activeGroupId);
  const paneStatuses = useExplorerStore((s) => s.paneStatuses);

  const activeGroup =
    tabGroups.find((g) => g.id === activeGroupId) ?? tabGroups[0];
  const activePane =
    activeGroup.panes.find((p) => p.id === activeGroup.activePaneId) ??
    activeGroup.panes[0];
  const activeTab =
    activePane.tabs.find((t) => t.id === activePane.activeTabId) ??
    activePane.tabs[0];
  const status = paneStatuses[activePane.id];

  return (
    <footer className="window-footer">
      <div className="footer-left">
        {status && (
          <>
            <span>
              {status.filteredTotal != null &&
              status.filteredTotal !== status.totalItems
                ? `${status.totalItems.toLocaleString()} / ${status.filteredTotal.toLocaleString()} 件を表示`
                : `${status.totalItems.toLocaleString()} 個の項目`}
            </span>
            {status.selectedCount > 0 && (
              <>
                <span className="footer-sep" />
                <span>
                  {status.selectedCount.toLocaleString()} 個を選択
                  {status.selectedBytes > 0
                    ? ` (${formatBytes(status.selectedBytes)})`
                    : ""}
                </span>
              </>
            )}
            {status.calculatingCount > 0 && (
              <>
                <span className="footer-sep" />
                <span className="footer-calc-pill">
                  <Loader2 size={11} className="footer-spin" />
                  <span>サイズ計算中 ({status.calculatingCount})</span>
                </span>
              </>
            )}
          </>
        )}
      </div>

      <div className="footer-right">
        {/* Quick View Mode Switcher (Win11 Explorer bottom-right style) */}
        <div className="footer-splits" title="表示モード切替">
          <button
            type="button"
            className={`footer-split-btn${
              activeTab.viewMode === "details" ? " active" : ""
            }`}
            title="詳細表示"
            onClick={() => setTabViewMode(activePane.id, "details")}
          >
            <List size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className={`footer-split-btn${
              activeTab.viewMode === "medium" ? " active" : ""
            }`}
            title="中アイコン表示"
            onClick={() => setTabViewMode(activePane.id, "medium")}
          >
            <LayoutGrid size={13.5} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className={`footer-split-btn${
              activeTab.viewMode === "large" ? " active" : ""
            }`}
            title="大アイコン表示"
            onClick={() => setTabViewMode(activePane.id, "large")}
          >
            <SquareStack size={13.5} strokeWidth={1.75} />
          </button>
        </div>

        <span className="footer-sep" />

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
      </div>
    </footer>
  );
};
