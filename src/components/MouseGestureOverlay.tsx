import React, { useEffect, useRef, useState } from "react";
import {
  computeGestureDirection,
  INITIAL_MOUSE_GESTURE_STATE,
  stepMouseGesture,
  type MouseGestureEffect,
  type MouseGestureState,
} from "../models/mouseGesture";
import { isAnyModalOpen, useExplorerStore } from "../store/explorerStore";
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
    machine: MouseGestureState;
    startX: number;
    startY: number;
    lastAnchorX: number;
    lastAnchorY: number;
    points: Point[];
    targetPaneId: string | null;
    suppressTimer: ReturnType<typeof setTimeout> | null;
  }>({
    machine: INITIAL_MOUSE_GESTURE_STATE,
    startX: 0,
    startY: 0,
    lastAnchorX: 0,
    lastAnchorY: 0,
    points: [],
    targetPaneId: null,
    suppressTimer: null,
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
            s.pushToast("ロック中のタブは保護されています", "info");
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
            activeTab.pinned
              ? "タブのロックを解除しました"
              : "タブをロックしました",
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

    const applyEffects = (
      effects: MouseGestureEffect[],
      e?: MouseEvent,
      paneId?: string
    ) => {
      const st = stateRef.current;
      for (const fx of effects) {
        switch (fx.type) {
          case "ShowOverlay":
            setActive(true);
            break;
          case "HideOverlay":
            setActive(false);
            setPoints([]);
            setPattern("");
            break;
          case "ScheduleSuppressClear":
            if (st.suppressTimer) clearTimeout(st.suppressTimer);
            st.suppressTimer = setTimeout(() => {
              st.suppressTimer = null;
              const next = stepMouseGesture(st.machine, {
                type: "SuppressTimeout",
              });
              st.machine = next.state;
            }, 120);
            break;
          case "PreventContextMenu":
            if (st.suppressTimer) {
              clearTimeout(st.suppressTimer);
              st.suppressTimer = null;
            }
            e?.preventDefault();
            e?.stopPropagation();
            break;
          case "ExecuteAction": {
            const targetPane =
              paneId ?? useExplorerStore.getState().getActiveGroup().activePaneId;
            executeAction(fx.action as GestureActionId, targetPane);
            break;
          }
        }
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 2) return;
      const store = useExplorerStore.getState();
      const enabled = store.gesturesEnabled && !isAnyModalOpen(store);

      const st = stateRef.current;
      const res = stepMouseGesture(st.machine, {
        type: "RightDown",
        enabled,
      });
      st.machine = res.state;
      if (st.machine.phase === "Tracking") {
        const paneEl = (e.target as HTMLElement | null)?.closest("[data-pane-id]");
        st.targetPaneId =
          paneEl?.getAttribute("data-pane-id") ??
          store.getActiveGroup().activePaneId;
        st.startX = e.clientX;
        st.startY = e.clientY;
        st.lastAnchorX = e.clientX;
        st.lastAnchorY = e.clientY;
        st.points = [{ x: e.clientX, y: e.clientY }];
      }
      applyEffects(res.effects, e);
    };

    const onMouseMove = (e: MouseEvent) => {
      const st = stateRef.current;
      if (st.machine.phase !== "Tracking" && st.machine.phase !== "Engaged") {
        return;
      }

      const buttonHeld = (e.buttons & 2) !== 0;
      const distFromStart = Math.hypot(
        e.clientX - st.startX,
        e.clientY - st.startY
      );
      const threshold = useExplorerStore.getState().gestureThreshold;
      const segmentDir = computeGestureDirection(
        e.clientX - st.lastAnchorX,
        e.clientY - st.lastAnchorY,
        threshold
      );

      const res = stepMouseGesture(st.machine, {
        type: "Move",
        buttonHeld,
        distFromStart,
        segmentDir,
      });
      st.machine = res.state;
      applyEffects(res.effects, e);

      if (st.machine.phase !== "Engaged") return;

      st.points.push({ x: e.clientX, y: e.clientY });
      if (st.points.length > 260) {
        st.points = st.points.slice(-260);
      }
      if (segmentDir) {
        st.lastAnchorX = e.clientX;
        st.lastAnchorY = e.clientY;
      }
      setPattern(st.machine.pattern);
      setPoints([...st.points]);
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 2) return;
      const st = stateRef.current;
      if (st.machine.phase !== "Tracking" && st.machine.phase !== "Engaged") {
        return;
      }

      const matched = st.machine.pattern
        ? useExplorerStore
            .getState()
            .gestures.find((g) => g.pattern === st.machine.pattern)
        : undefined;
      const paneId =
        st.targetPaneId ?? useExplorerStore.getState().getActiveGroup().activePaneId;

      const res = stepMouseGesture(st.machine, {
        type: "RightUp",
        matchedAction: matched?.action ?? null,
      });
      st.machine = res.state;
      applyEffects(res.effects, e, paneId);
    };

    const onContextMenu = (e: MouseEvent) => {
      const st = stateRef.current;
      const res = stepMouseGesture(st.machine, { type: "ContextMenu" });
      st.machine = res.state;
      applyEffects(res.effects, e);
    };

    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mousemove", onMouseMove, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("contextmenu", onContextMenu, true);

    return () => {
      if (stateRef.current.suppressTimer) {
        clearTimeout(stateRef.current.suppressTimer);
        stateRef.current.suppressTimer = null;
      }
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mousemove", onMouseMove, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, []);

  const gestures = useExplorerStore((s) => s.gestures);
  const resolvedTheme = useExplorerStore((s) => s.resolvedTheme);
  if (!active) return null;

  const matched = gestures.find((g) => g.pattern === pattern);
  const polylinePoints = points.map((p) => `${p.x},${p.y}`).join(" ");
  const trailStroke = resolvedTheme === "dark" ? "#4cc2ff" : "#0067c0";
  const trailGlow =
    resolvedTheme === "dark"
      ? "rgba(76, 194, 255, 0.25)"
      : "rgba(0, 103, 192, 0.22)";

  return (
    <div className="gesture-overlay">
      <svg width="100%" height="100%">
        <polyline
          points={polylinePoints}
          fill="none"
          stroke={trailGlow}
          strokeWidth={8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polyline
          points={polylinePoints}
          fill="none"
          stroke={trailStroke}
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
