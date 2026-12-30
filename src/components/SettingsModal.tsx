import React, { useState } from "react";
import { Plus, RotateCcw, Trash2, X } from "lucide-react";
import { useExplorerStore } from "../store/explorerStore";
import type { GestureActionId, GestureBinding } from "../types";
import { GESTURE_ACTION_LABELS, patternToArrows } from "../utils";

const ALL_ACTIONS = Object.keys(GESTURE_ACTION_LABELS) as GestureActionId[];

export const SettingsModal: React.FC = () => {
  const open = useExplorerStore((s) => s.settingsOpen);
  const setSettingsOpen = useExplorerStore((s) => s.setSettingsOpen);
  const gesturesEnabled = useExplorerStore((s) => s.gesturesEnabled);
  const setGesturesEnabled = useExplorerStore((s) => s.setGesturesEnabled);
  const gestureThreshold = useExplorerStore((s) => s.gestureThreshold);
  const setGestureThreshold = useExplorerStore((s) => s.setGestureThreshold);
  const gestures = useExplorerStore((s) => s.gestures);
  const setGestures = useExplorerStore((s) => s.setGestures);
  const resetGestures = useExplorerStore((s) => s.resetGestures);

  const [newPattern, setNewPattern] = useState("");
  const [newAction, setNewAction] = useState<GestureActionId>("nav.back");

  if (!open) return null;

  const sanitizePattern = (raw: string) =>
    raw
      .toUpperCase()
      .replace(/[^UDLR]/g, "")
      .slice(0, 6);

  const updateRow = (idx: number, patch: Partial<GestureBinding>) => {
    setGestures(gestures.map((g, i) => (i === idx ? { ...g, ...patch } : g)));
  };

  const removeRow = (idx: number) => {
    setGestures(gestures.filter((_, i) => i !== idx));
  };

  const addRow = () => {
    const clean = sanitizePattern(newPattern);
    if (!clean) return;
    const filtered = gestures.filter((g) => g.pattern !== clean);
    setGestures([...filtered, { pattern: clean, action: newAction }]);
    setNewPattern("");
  };

  return (
    <div className="modal-backdrop" onMouseDown={() => setSettingsOpen(false)}>
      <div className="modal-card" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>マウスジェスチャ ＆ ショートカット設定</span>
          <button
            type="button"
            className="nav-ghost-btn"
            onClick={() => setSettingsOpen(false)}
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "7px 10px",
              background: "#f7f7f7",
              border: "1px solid var(--border)",
            }}
          >
            <div>
              <div style={{ fontWeight: 600 }}>右ドラッグ マウスジェスチャを有効化</div>
              <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                右ボタンを押したまま上下左右（U / D / L / R）に動かして操作します
              </div>
            </div>
            <input
              type="checkbox"
              checked={gesturesEnabled}
              onChange={(e) => setGesturesEnabled(e.target.checked)}
              style={{ width: 15, height: 15, accentColor: "#0067c0" }}
            />
          </div>

          <label className="field-label">
            認識感度（最小移動距離: {gestureThreshold}px）
            <input
              type="range"
              min={14}
              max={64}
              value={gestureThreshold}
              onChange={(e) => setGestureThreshold(Number(e.target.value))}
            />
          </label>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <span style={{ fontWeight: 600, fontSize: 12 }}>
              ジェスチャ割り当て一覧（U=↑ D=↓ L=← R=→）
            </span>
            <button
              type="button"
              className="btn"
              style={{ height: 24, fontSize: 11.5 }}
              onClick={resetGestures}
            >
              <RotateCcw size={12} />
              初期値に戻す
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            {gestures.map((g, idx) => (
              <div key={`${g.pattern}-${idx}`} className="gesture-row">
                <input
                  className="text-input"
                  style={{ fontFamily: "var(--font-mono)" }}
                  value={g.pattern}
                  onChange={(e) =>
                    updateRow(idx, { pattern: sanitizePattern(e.target.value) })
                  }
                />
                <span
                  style={{
                    textAlign: "center",
                    fontSize: 13.5,
                    color: "var(--accent)",
                    fontWeight: 700,
                  }}
                >
                  {patternToArrows(g.pattern)}
                </span>
                <select
                  className="select-input"
                  value={g.action}
                  onChange={(e) =>
                    updateRow(idx, { action: e.target.value as GestureActionId })
                  }
                >
                  {ALL_ACTIONS.map((a) => (
                    <option key={a} value={a}>
                      {GESTURE_ACTION_LABELS[a]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="nav-ghost-btn"
                  title="削除"
                  onClick={() => removeRow(idx)}
                >
                  <Trash2 size={13} color="#c42b1c" />
                </button>
              </div>
            ))}
          </div>

          <div
            className="gesture-row"
            style={{ paddingTop: 6, borderTop: "1px solid var(--border)" }}
          >
            <input
              className="text-input"
              style={{ fontFamily: "var(--font-mono)" }}
              placeholder="例: RDL"
              value={newPattern}
              onChange={(e) => setNewPattern(sanitizePattern(e.target.value))}
            />
            <span
              style={{
                textAlign: "center",
                fontSize: 13.5,
                color: "var(--accent)",
              }}
            >
              {patternToArrows(newPattern) || "—"}
            </span>
            <select
              className="select-input"
              value={newAction}
              onChange={(e) => setNewAction(e.target.value as GestureActionId)}
            >
              {ALL_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {GESTURE_ACTION_LABELS[a]}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="nav-ghost-btn"
              title="追加"
              onClick={addRow}
            >
              <Plus size={14} color="#0067c0" />
            </button>
          </div>

          <div
            style={{
              marginTop: 4,
              padding: "8px 10px",
              background: "#f7f7f7",
              border: "1px solid var(--border)",
              fontSize: 11.5,
              color: "var(--text-sub)",
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "4px 14px",
            }}
          >
            <div><b>余白ダブルクリック</b> : 一つ上の階層へ</div>
            <div><b>マウス 戻る / 進むボタン</b> : 履歴の戻る / 進む</div>
            <div><b>Ctrl + 1 / 2 / 3 / 4</b> : 1〜4画面分割</div>
            <div><b>Ctrl + T / W / Shift+T</b> : 新規 / 閉じる / 復元</div>
            <div><b>Ctrl + Tab</b> : タブ切替</div>
            <div><b>Ctrl + F</b> : フィルタにフォーカス</div>
            <div><b>F2 / Del / Shift+Del</b> : 名前変更 / 削除</div>
            <div><b>フォルダー中クリック</b> : 新しいタブで開く</div>
          </div>
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setSettingsOpen(false)}
          >
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
};
