import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalA11yOptions {
  /** Leaves the keyboard to someone else (e.g. while a shortcut is recorded) without closing. */
  suspended?: boolean;
  /** Focuses the container (needs `tabIndex={-1}`) instead of its first control. */
  focusContainer?: boolean;
}

/** Open modals, topmost last. Only the topmost one reacts to the keyboard. */
const openModals: object[] = [];

/**
 * Provides modal dialog accessibility: traps Tab/Shift+Tab focus inside `containerRef`,
 * restores previous focus on close, and optionally invokes `onEscape` on Escape.
 */
export function useModalA11y(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onEscape?: () => void,
  options: ModalA11yOptions = {}
) {
  // Read through a ref: callers pass a new function on every render, and re-running the effect
  // below would throw the focus out of the dialog on each keystroke
  const latest = useRef({ onEscape, options });
  latest.current = { onEscape, options };

  useEffect(() => {
    if (!open) return;
    const token = {};
    openModals.push(token);
    const previouslyFocused = document.activeElement as HTMLElement | null;

    const frame = requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container || container.contains(document.activeElement)) return;
      const first = latest.current.options.focusContainer
        ? container
        : container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      first?.focus();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (openModals[openModals.length - 1] !== token) return;
      // Escape and Tab belong to the IME while it is composing
      if (e.isComposing || e.keyCode === 229) return;
      const { onEscape: escape, options: opts } = latest.current;
      if (opts.suspended) return;
      if (e.key === "Escape" && escape) {
        e.preventDefault();
        e.stopPropagation();
        escape();
        return;
      }
      if (e.key !== "Tab") return;
      const container = containerRef.current;
      if (!container) return;
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const outside = active === container || !container.contains(active);
      if (e.shiftKey ? outside || active === first : outside || active === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown, true);
      openModals.splice(openModals.indexOf(token), 1);
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, [open, containerRef]);
}
