import React, { useEffect, useRef } from "react";
import { Copy, Files, Layers, MoveRight } from "lucide-react";
import { api } from "../api";
import { useExplorerStore } from "../store/explorerStore";
import {
  getTabTitle,
  isPcPath,
  isZipVirtualPath,
  normalizePathKey,
  planDrop,
  toNavigablePaths,
} from "../utils";

/**
 * Global Pointer-based internal Drag & Drop controller + Ghost Badge.
 * - Handles file drag -> folder / pane / sidebar / bookmark / tabstrip
 * - Handles tab drag -> reorder or move across panes
 * - Uses pointer capture so fast drags outside the window are ALWAYS detected,
 *   then releases capture and hands off to native Windows OLE `DoDragDrop` on the main UI thread!
 */
export const DragGhostOverlay: React.FC = () => {
  const internalDrag = useExplorerStore((s) => s.internalDrag);
  const hoveredElRef = useRef<HTMLElement | null>(null);
  const capturedPointerIdRef = useRef<number | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const posRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(() => {
    const clearHover = () => {
      if (hoveredElRef.current) {
        hoveredElRef.current.classList.remove("ptr-drop-hover");
        hoveredElRef.current = null;
      }
    };

    const releaseCaptureSafe = () => {
      const pid = capturedPointerIdRef.current;
      if (pid !== null) {
        capturedPointerIdRef.current = null;
        try {
          if (document.documentElement.hasPointerCapture(pid)) {
            document.documentElement.releasePointerCapture(pid);
          }
        } catch {
          // ignore
        }
      }
    };

    const acquireCaptureSafe = (pid?: number) => {
      if (pid == null || capturedPointerIdRef.current === pid) return;
      try {
        document.documentElement.setPointerCapture(pid);
        capturedPointerIdRef.current = pid;
      } catch {
        // ignore if pointer is no longer active
      }
    };

    const handoffToNativeDrag = async (paths: string[]) => {
      const s = useExplorerStore.getState();
      clearHover();
      releaseCaptureSafe();
      s.setInternalDrag(null);
      s.setNativeDragActive(true);

      try {
        let realPaths = paths;
        if (paths.some(isZipVirtualPath)) {
          const zps = paths.filter(isZipVirtualPath);
          const norms = paths.filter((p) => !isZipVirtualPath(p));
          const tempFiles = await api.extractZipItemsToTemp(zps);
          realPaths = [...norms, ...tempFiles];
        }
        const outcome = await api.startNativeDrag(realPaths);
        if (outcome === "move" || outcome === "drop") {
          useExplorerStore.getState().triggerPaneRefresh();
        }
      } catch (err) {
        useExplorerStore
          .getState()
          .pushToast(`外部ドラッグエラー: ${String(err)}`, "error");
      } finally {
        setTimeout(() => {
          useExplorerStore.getState().setNativeDragActive(false);
        }, 150);
      }
    };

    const findDropTarget = (x: number, y: number, kind: "files" | "tab"): HTMLElement | null => {
      const els = document.elementsFromPoint(x, y) as HTMLElement[];
      if (kind === "tab") {
        for (const el of els) {
          if (el.dataset.dropTabId || el.dataset.dropTabstripPaneId) return el;
        }
        return null;
      }
      for (const el of els) {
        if (
          el.dataset.dropBookmark === "1" ||
          el.dataset.dropTabstripPaneId ||
          el.dataset.dropDir ||
          el.dataset.dropPaneDir
        ) {
          return el;
        }
      }
      return null;
    };

    const onPointerMove = (e: PointerEvent) => {
      const s = useExplorerStore.getState();
      const drag = s.internalDrag;
      if (!drag) return;

      if ((e.buttons & 1) === 0) {
        clearHover();
        releaseCaptureSafe();
        s.setInternalDrag(null);
        return;
      }

      const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
      posRef.current = { x: e.clientX, y: e.clientY };
      if (!drag.active) {
        if (dist < 6) return;
        if (drag.kind === "files") {
          acquireCaptureSafe(drag.pointerId ?? e.pointerId);
        }
        s.setInternalDrag({
          ...drag,
          active: true,
          curX: e.clientX,
          curY: e.clientY,
          ...(drag.kind === "files" ? { isCopy: e.ctrlKey } : {}),
        });
        return;
      }

      // Detect leaving window bounds (pointer capture ensures we receive coordinates outside viewport!)
      const outOfBounds =
        e.clientX <= 2 ||
        e.clientY <= 2 ||
        e.clientX >= window.innerWidth - 2 ||
        e.clientY >= window.innerHeight - 2;

      if (drag.kind === "files" && outOfBounds && !drag.nativeStarted) {
        void handoffToNativeDrag(drag.paths);
        return;
      }

      // Update ghost position directly via DOM transform (zero React re-renders per frame!)
      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate3d(${e.clientX + 14}px, ${e.clientY + 14}px, 0)`;
      }
      if (drag.kind === "files" && drag.isCopy !== e.ctrlKey) {
        s.setInternalDrag({
          ...drag,
          curX: e.clientX,
          curY: e.clientY,
          isCopy: e.ctrlKey,
        });
      }

      const target = findDropTarget(e.clientX, e.clientY, drag.kind);
      if (hoveredElRef.current !== target) {
        clearHover();
        if (target) {
          target.classList.add("ptr-drop-hover");
          hoveredElRef.current = target;
        }
      }
    };

    const onDocumentPointerLeave = (e: PointerEvent) => {
      const s = useExplorerStore.getState();
      const drag = s.internalDrag;
      if (!drag || !drag.active || drag.kind !== "files" || drag.nativeStarted) {
        return;
      }
      if ((e.buttons & 1) === 0) return;
      void handoffToNativeDrag(drag.paths);
    };

    const onPointerUp = (e: PointerEvent) => {
      const s = useExplorerStore.getState();
      const drag = s.internalDrag;
      if (!drag) return;

      const wasActive = drag.active;
      clearHover();
      releaseCaptureSafe();
      s.setInternalDrag(null);
      if (!wasActive) return;

      const target = findDropTarget(e.clientX, e.clientY, drag.kind);
      if (!target) return;

      if (drag.kind === "tab") {
        const dropTabId = target.dataset.dropTabId;
        const dropPaneId =
          target.dataset.dropTabPaneId || target.dataset.dropTabstripPaneId;
        if (!dropPaneId) return;
        if (dropPaneId === drag.paneId) {
          if (dropTabId && dropTabId !== drag.tabId) {
            s.reorderTab(drag.paneId, drag.tabId, dropTabId);
          }
        } else {
          s.moveTabToPane(drag.paneId, drag.tabId, dropPaneId);
        }
        return;
      }

      // File drop inside app
      const tabstripPane = target.dataset.dropTabstripPaneId;
      if (target.dataset.dropBookmark === "1" || tabstripPane) {
        const places = toNavigablePaths(drag.paths, drag.dirs);
        if (places.length === 0) {
          s.pushToast("ここにはフォルダーか ZIP をドロップしてください", "info");
        }
        for (const p of places) {
          if (tabstripPane) s.openTab(tabstripPane, p, { activate: true });
          else s.addFavorite(getTabTitle(p), p);
        }
        return;
      }

      const destDir = target.dataset.dropDir || target.dataset.dropPaneDir;
      if (destDir && !isPcPath(destDir)) {
        const isMove = !e.ctrlKey;
        const plan = planDrop(drag.paths, destDir, isMove);
        if (plan.blocked) {
          // Releasing a folder on itself is just an aborted drag
          const onItself =
            drag.paths.length === 1 &&
            normalizePathKey(drag.paths[0]) === normalizePathKey(destDir);
          if (!onItself) {
            s.pushToast("フォルダーをそれ自身の中へは移動・コピーできません", "error");
          }
        } else if (plan.items.length > 0) {
          void s.executeTransfer(plan.items, destDir, isMove);
        }
      }
    };

    const onPointerCancel = () => {
      const s = useExplorerStore.getState();
      if (!s.internalDrag) return;
      clearHover();
      releaseCaptureSafe();
      s.setInternalDrag(null);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const s = useExplorerStore.getState();
      if (!s.internalDrag?.active) return;
      if (e.key === "Escape") {
        clearHover();
        releaseCaptureSafe();
        s.setInternalDrag(null);
      } else if (e.key === "Control" && s.internalDrag.kind === "files") {
        s.setInternalDrag({ ...s.internalDrag, isCopy: true });
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const s = useExplorerStore.getState();
      if (
        e.key === "Control" &&
        s.internalDrag?.kind === "files" &&
        s.internalDrag.active
      ) {
        s.setInternalDrag({ ...s.internalDrag, isCopy: false });
      }
    };

    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    document.documentElement.addEventListener("pointerleave", onDocumentPointerLeave);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      clearHover();
      releaseCaptureSafe();
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      document.documentElement.removeEventListener("pointerleave", onDocumentPointerLeave);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, []);

  if (!internalDrag || !internalDrag.active) return null;

  return (
    <div
      ref={ghostRef}
      className="drag-ghost-pill"
      style={{
        left: 0,
        top: 0,
        transform: `translate3d(${(posRef.current.x || internalDrag.curX) + 14}px, ${(posRef.current.y || internalDrag.curY) + 14}px, 0)`,
      }}
    >
      {internalDrag.kind === "tab" ? (
        <>
          <Layers size={13} color="var(--accent)" />
          <span>タブ: {internalDrag.title}</span>
        </>
      ) : (
        <>
          {internalDrag.isCopy ? (
            <Copy size={13} color="var(--success)" />
          ) : (
            <MoveRight size={13} color="var(--accent)" />
          )}
          <Files size={13} />
          <span>
            {internalDrag.paths.length === 1
              ? getTabTitle(internalDrag.paths[0])
              : `${internalDrag.paths.length} 件の項目`}
          </span>
          <span className="drag-ghost-mode">
            {internalDrag.isCopy || internalDrag.paths.some(isZipVirtualPath)
              ? "コピー"
              : "移動"}
          </span>
        </>
      )}
    </div>
  );
};
