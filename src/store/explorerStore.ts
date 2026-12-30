import { create } from "zustand";
import {
  DEFAULT_GESTURES,
  GROUP_COLORS,
  visiblePaneCount,
} from "./sessionHelpers";
import { createGroupsLayoutSlice } from "./slices/groupsLayoutSlice";
import { createSettingsSlice } from "./slices/settingsSlice";
import { createTabsSlice } from "./slices/tabsSlice";
import { createTransferSlice } from "./slices/transferSlice";
import type { ExplorerStore } from "./slices/types";
import { createUndoRedoSlice } from "./slices/undoRedoSlice";

export { DEFAULT_GESTURES, GROUP_COLORS, visiblePaneCount };
export type { ExplorerStore };

/** Whether a dialog covers the panes: shortcuts, drops and gestures must not reach them then. */
export function isAnyModalOpen(s: ExplorerStore): boolean {
  return (
    s.settingsOpen ||
    s.commandPaletteOpen ||
    s.quickPreview !== null ||
    Boolean(s.batchRenameEntries?.length) ||
    s.conflictPrompt !== null ||
    s.zipViewerPath !== null
  );
}

export const useExplorerStore = create<ExplorerStore>((...a) => ({
  ...createGroupsLayoutSlice(...a),
  ...createTabsSlice(...a),
  ...createTransferSlice(...a),
  ...createUndoRedoSlice(...a),
  ...createSettingsSlice(...a),
}));
