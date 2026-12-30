/**
 * Position in a list that can be re-sorted, filtered or reloaded at any time. Remembering the item
 * keeps the cursor on it; the index only serves as a substitute once the item is gone.
 */
export interface ListCursor {
  path: string;
  index: number;
}

export function cursorAt(
  entries: readonly { path: string }[],
  index: number
): ListCursor | null {
  const entry = entries[index];
  return entry ? { path: entry.path, index } : null;
}

/** Current index of the cursor, always valid for `entries`; -1 if there is none. */
export function resolveCursor(
  entries: readonly { path: string }[],
  cursor: ListCursor | null
): number {
  if (!cursor || entries.length === 0) return -1;
  if (entries[cursor.index]?.path === cursor.path) return cursor.index;
  const found = entries.findIndex((e) => e.path === cursor.path);
  return found >= 0 ? found : Math.min(cursor.index, entries.length - 1);
}

export function pathsBetween(
  entries: readonly { path: string }[],
  a: number,
  b: number
): string[] {
  return entries.slice(Math.min(a, b), Math.max(a, b) + 1).map((e) => e.path);
}
