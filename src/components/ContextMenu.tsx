import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface ContextMenuItem {
  type?: "item" | "separator" | "label" | "custom";
  label?: string;
  title?: string;
  icon?: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  render?: (close: () => void) => React.ReactNode;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
  /** The button that opened the menu. A press on it is left to its own click handler. */
  trigger?: HTMLElement | null;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  x,
  y,
  items,
  onClose,
  trigger,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ onClose, trigger });
  latest.current = { onClose, trigger };
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - rect.width - 8);
    const top = Math.min(y, window.innerHeight - rect.height - 8);
    setPos({ left: Math.max(6, left), top: Math.max(6, top) });
  }, [x, y, items]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // Closing here as well would make the click that follows open the menu again
      if (latest.current.trigger?.contains(target)) return;
      if (ref.current && !ref.current.contains(target)) latest.current.onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      // Only the menu closes; the selection, dialog or search below it stays
      e.preventDefault();
      e.stopPropagation();
      latest.current.onClose();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  return (
    <div
      ref={ref}
      className="context-menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, idx) => {
        if (item.type === "separator") {
          return <div key={idx} className="ctx-sep" />;
        }
        if (item.type === "label") {
          return (
            <div key={idx} className="ctx-section-label">
              {item.label}
            </div>
          );
        }
        if (item.type === "custom" && item.render) {
          return <React.Fragment key={idx}>{item.render(onClose)}</React.Fragment>;
        }
        return (
          <button
            key={idx}
            type="button"
            className={`ctx-item${item.danger ? " danger" : ""}`}
            disabled={item.disabled}
            title={item.title}
            onClick={() => {
              onClose();
              item.onClick?.();
            }}
          >
            <span className="ctx-item-left">
              {item.icon}
              <span>{item.label}</span>
            </span>
            {item.shortcut && (
              <span className="ctx-shortcut">{item.shortcut}</span>
            )}
          </button>
        );
      })}
    </div>
  );
};
