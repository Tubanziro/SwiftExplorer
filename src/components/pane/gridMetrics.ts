import type { ViewMode } from "../../types";
import type { VirtualRowItem } from "./usePaneViewModel";

/** Must match `.icon-grid-row`, `.icon-tile` and `.thumb-tile-*` in the style sheets. */
const GRID_PADDING_X = 10;
const GRID_PADDING_Y = 5;
const GRID_GAP = 5;
const TILE_PADDING_Y = 14;
const TILE_ITEM_GAP = 5;
const TILE_LABEL_HEIGHT = 29; // two lines
const TILE_SUB_HEIGHT = 15;

/** `.file-row-track` is indented by this much. */
const DETAIL_INDENT = 4;

export function getTileWidth(viewMode: ViewMode): number {
  return viewMode === "large" ? 132 : 104;
}

/** Height of a grid row; `withSub` if tiles may show a folder size below their name. */
export function getTileRowHeight(viewMode: ViewMode, withSub: boolean): number {
  const image = viewMode === "large" ? 82 : 58;
  return (
    2 * GRID_PADDING_Y +
    TILE_PADDING_Y +
    image +
    TILE_ITEM_GAP +
    TILE_LABEL_HEIGHT +
    (withSub ? TILE_ITEM_GAP + TILE_SUB_HEIGHT : 0)
  );
}

export function getGridColumns(containerWidth: number, viewMode: ViewMode): number {
  const usable = containerWidth - 2 * GRID_PADDING_X + GRID_GAP;
  return Math.max(1, Math.floor(usable / (getTileWidth(viewMode) + GRID_GAP)));
}

export interface ContentRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Items touched by a selection rectangle given in content coordinates. Worked out from the layout
 * instead of the DOM, because rows scrolled out of view are not rendered.
 */
export function pathsInRect(
  rows: readonly VirtualRowItem[],
  spans: readonly { start: number; end: number }[],
  rect: ContentRect,
  viewMode: ViewMode,
  detailsWidth: number
): string[] {
  const count = Math.min(rows.length, spans.length);
  // First row that ends below the top edge
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].end < rect.top) lo = mid + 1;
    else hi = mid;
  }

  const tileWidth = getTileWidth(viewMode);
  const out: string[] = [];
  for (let i = lo; i < count && spans[i].start <= rect.bottom; i++) {
    const row = rows[i];
    if (row.kind === "detail") {
      if (rect.left <= DETAIL_INDENT + detailsWidth && rect.right >= DETAIL_INDENT) {
        out.push(row.entry.path);
      }
    } else if (row.kind === "grid") {
      if (
        rect.bottom < spans[i].start + GRID_PADDING_Y ||
        rect.top > spans[i].end - GRID_PADDING_Y
      ) {
        continue;
      }
      row.entries.forEach(({ entry }, col) => {
        const x = GRID_PADDING_X + col * (tileWidth + GRID_GAP);
        if (rect.left <= x + tileWidth && rect.right >= x) out.push(entry.path);
      });
    }
  }
  return out;
}
