import { useCallback, useEffect, useRef } from "react";

/**
 * Returns `begin(onMove, onEnd)`, which follows the mouse until the button is released. The window
 * listeners are also removed if the release goes unnoticed (outside the window) or on unmount.
 */
export function useWindowDrag() {
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopRef.current?.(), []);

  return useCallback((onMove: (e: MouseEvent) => void, onEnd?: () => void) => {
    stopRef.current?.();
    const stop = () => {
      stopRef.current = null;
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", stop);
      window.removeEventListener("blur", stop);
      onEnd?.();
    };
    const move = (e: MouseEvent) => {
      if ((e.buttons & 1) === 0) stop();
      else onMove(e);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
    window.addEventListener("blur", stop);
    stopRef.current = stop;
  }, []);
}
