import React, { useEffect, useRef, useState } from "react";
import { useExplorerStore } from "../store/explorerStore";
import type { GestureActionId } from "../types";
import { GESTURE_ACTION_LABELS, getParentDir, patternToArrows } from "../utils";

interface Point {
  x: number;
  y: number;
}

export const MouseGestureOverlay: React.FC = () => {
  const [active, setActive] = useState(false);
  const [points, setPoints] = useState<Point[]>([]);
  const [pattern, setPattern] = useState("");

  const stateRef = useRef<{
    tracking: boolean;
    engaged: boolean;
    startX: number;
    startY: number;
    lastAnchorX: number;
    lastAnchorY: number;
    pattern: string;
    points: Point[];
    targetPaneId: string | null;
    suppressNextContextMenu: boolean;
  }>({
    tracking: false,
    engaged: false,
    startX: 0,
    startY: 0,
    lastAnchorX: 0,
    lastAnchorY: 0,
    pattern: "",
    points: [],
    targetPaneId: null,
    suppressNextContextMenu: false,
  });

  useEffect(() => {
    const executeAction = (action: GestureActionId, paneId: string) => {
      const s = useExplorerStore.getState();
      const group = s.getActiveGroup();
      const pane = group.panes.find((p) => p.id === paneId) ?? group.panes[0];
      if (!pane) return;
      const activeTab =
        pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0];

      switch (action) {
        case "nav.back":
          s.goBack(pane.id);
          break;
        case "nav.forward":
          s.goForward(pane.id);
          break;
        case "nav.up": {
          const parent = getParentDir(activeTab.path);
          if (parent) s.navigateTab(pane.id, parent);
          break;
        }
        case "nav.refresh":
          s.triggerPaneRefresh(pane.id);
          break;
        case "tab.new":
          s.openTab(pane.id, activeTab.path, { activate: true });
          break;
        case "tab.close":
          if (activeTab.pinned) {
            s.pushToast("ピン止めタブは保護されています", "info");
          } else {
            s.closeTab(pane.id, activeTab.id);
          }
          break;
        case "tab.reopen":
          s.reopenClosedTab(pane.id);
          break;
        case "tab.next":
          s.switchTabRelative(pane.id, 1);
          break;
        case "tab.prev":
          s.switchTabRelative(pane.id, -1);
          break;
        case "tab.pin":
          s.togglePinTab(pane.id, activeTab.id);
          s.pushToast(
            activeTab.pinned ? "ピン止めを解除しました" : "タブをピン止めしました",
            "info"
          );
          break;
        case "tab.dedupPane":
          s.removeDuplicateTabsInPane(pane.id);
          break;
        case "tab.dedupAll":
          s.removeDuplicateTabsAll();
          break;
        case "view.toggleFolderSize":
          s.toggleFolderSizes();
          s.pushToast(
            useExplorerStore.getState().showFolderSizes
              ? "フォルダーサイズ表示: ON"
              : "フォルダーサイズ表示: OFF",
            "info"
          );
          break;
        case "view.toggleHidden":
          s.toggleHidden();
          break;
        case "layout.cycle":
          s.cycleLayout();
          break;
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 2) return;
      const store = useExplorerStore.getState();
      if (!store.gesturesEnabled || store.settingsOpen) return;

      const paneEl = (e.target as HTMLElement | null)?.closest("[data-pane-id]");
      const paneId =
        paneEl?.getAttribute("data-pane-id") ?? store.getActiveGroup().activePaneId;

      stateRef.current = {
        tracking: true,
        engaged: false,
        startX: e.clientX,
        startY: e.clientY,
        lastAnchorX: e.clientX,
        lastAnchorY: e.clientY,
        pattern: "",
        points: [{ x: e.clientX, y: e.clientY }],
        targetPaneId: paneId,
        suppressNextContextMenu: false,
      };
    };

    const onMouseMove = (e: MouseEvent) => {
      const st = stateRef.current;
      if (!st.tracking) return;
      if ((e.buttons & 2) === 0) {
        st.tracking = false;
        setActive(false);
        return;
      }

      const threshold = useExplorerStore.getState().gestureThreshold;
      const dxTotal = e.clientX - st.startX;
      const dyTotal = e.clientY - st.startY;

      if (!st.engaged && Math.hypot(dxTotal, dyTotal) >= 14) {
        st.engaged = true;
        setActive(true);
      }

      if (!st.engaged) return;

      st.points.push({ x: e.clientX, y: e.clientY });
      if (st.points.length > 260) {
        st.points = st.points.slice(-260);
      }

      const dx = e.clientX - st.lastAnchorX;
      const dy = e.clientY - st.lastAnchorY;
      const dist = Math.hypot(dx, dy);

      if (dist >= threshold) {
        const dir =
          Math.abs(dx) > Math.abs(dy)
            ? dx > 0
              ? "R"
              : "L"
            : dy > 0
            ? "D"
            : "U";

        if (st.pattern[st.pattern.length - 1] !== dir) {
          st.pattern += dir;
          setPattern(st.pattern);
        }
        st.lastAnchorX = e.clientX;
        st.lastAnchorY = e.clientY;
      }

      setPoints([...st.points]);
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 2) return;
      const st = stateRef.current;
      if (!st.tracking) return;
      st.tracking = false;

      if (st.engaged) {
        st.suppressNextContextMenu = true;
        setTimeout(() => {
          stateRef.current.suppressNextContextMenu = false;
        }, 120);

        const pat = st.pattern;
        const paneId =
          st.targetPaneId ?? useExplorerStore.getState().getActiveGroup().activePaneId;
        setActive(false);
        setPoints([]);
        setPattern("");

        if (pat) {
          const binding = useExplorerStore
            .getState()
            .gestures.find((g) => g.pattern === pat);
          if (binding) {
            executeAction(binding.action, paneId);
          }
        }
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      if (stateRef.current.suppressNextContextMenu) {
        e.preventDefault();
        e.stopPropagation();
        stateRef.current.suppressNextContextMenu = false;
      }
    };

    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mousemove", onMouseMove, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("contextmenu", onContextMenu, true);

    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mousemove", onMouseMove, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, []);

  const gestures = useExplorerStore((s) => s.gestures);
  if (!active) return null;

  const matched = gestures.find((g) => g.pattern === pattern);
  const polylinePoints = points.map((p) => `${p.x},${p.y}`).join(" ");

  return (
    <div className="gesture-overlay">
      <svg width="100%" height="100%">
        <polyline
          points={polylinePoints}
          fill="none"
          stroke="rgba(0, 103, 192, 0.22)"
          strokeWidth={7}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polyline
          points={polylinePoints}
          fill="none"
          stroke="#0067c0"
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>

      {pattern && (
        <div className="gesture-hud">
          <div className="gesture-arrows">{patternToArrows(pattern)}</div>
          <div
            className={`gesture-action-label${matched ? "" : " unmatched"}`}
          >
            {matched
              ? GESTURE_ACTION_LABELS[matched.action]
              : "未割り当てのジェスチャ"}
          </div>
        </div>
      )}
    </div>
  );
};
