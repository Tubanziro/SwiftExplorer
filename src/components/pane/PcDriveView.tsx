import React, { useState } from "react";
import { ChevronDown, ChevronRight, HardDrive } from "lucide-react";
import type { DriveInfo } from "../../types";
import { formatBytes } from "../../utils";

interface PcDriveViewProps {
  drives: DriveInfo[];
  largePathIcons: Record<string, string>;
  selectedDrivePath: string | null;
  onSelectDrive: (path: string | null) => void;
  onOpenDrive: (path: string, newTab?: boolean) => void;
  onDriveContextMenu: (e: React.MouseEvent, drive: DriveInfo) => void;
}

export const PcDriveView: React.FC<PcDriveViewProps> = ({
  drives,
  largePathIcons,
  selectedDrivePath,
  onSelectDrive,
  onOpenDrive,
  onDriveContextMenu,
}) => {
  const [pcDrivesOpen, setPcDrivesOpen] = useState(true);

  return (
    <div
      className="pc-view"
      tabIndex={0}
      onClick={(e) => {
        if (e.target === e.currentTarget) onSelectDrive(null);
      }}
      onKeyDown={(e) => {
        // Enter on a focused button (a drive, the section header) is that button's business
        if (e.key === "Enter" && e.target === e.currentTarget && selectedDrivePath) {
          onOpenDrive(selectedDrivePath, false);
        }
      }}
    >
      <button
        type="button"
        className="pc-section-header"
        onClick={() => setPcDrivesOpen((v) => !v)}
      >
        {pcDrivesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span>デバイスとドライブ ({drives.length})</span>
        <span className="pc-section-line" />
      </button>

      {pcDrivesOpen && (
        <div className="pc-drives-grid">
          {drives.map((d) => {
            const used = d.totalBytes > 0 ? d.totalBytes - d.freeBytes : 0;
            const pct =
              d.totalBytes > 0 ? Math.min(100, (used / d.totalBytes) * 100) : 0;
            const isSel = selectedDrivePath === d.path;
            const icon = largePathIcons[d.path];

            return (
              <button
                key={d.path}
                type="button"
                data-drop-dir={d.path}
                className={`pc-drive-card${isSel ? " selected" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectDrive(d.path);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onOpenDrive(d.path, false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    onOpenDrive(d.path, e.ctrlKey);
                  }
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    onOpenDrive(d.path, true);
                  }
                }}
                onContextMenu={(e) => onDriveContextMenu(e, d)}
              >
                <div className="pc-drive-icon-wrap">
                  {icon ? (
                    <img
                      src={icon}
                      alt=""
                      width={36}
                      height={36}
                      draggable={false}
                    />
                  ) : (
                    <HardDrive size={30} color="var(--text-sub)" />
                  )}
                </div>
                <div className="pc-drive-info">
                  <div className="pc-drive-title">
                    {d.label} ({d.letter})
                  </div>
                  {d.totalBytes > 0 && (
                    <>
                      <div className="pc-drive-bar-track">
                        <div
                          className={`pc-drive-bar-fill${
                            pct > 90 ? " danger" : ""
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="pc-drive-free">
                        空き領域 {formatBytes(d.freeBytes)} /{" "}
                        {formatBytes(d.totalBytes)}
                      </div>
                    </>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
