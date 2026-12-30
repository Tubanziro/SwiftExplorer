import React, { useEffect, useRef, useState } from "react";
import {
  Keyboard,
  Monitor,
  Moon,
  MousePointerClick,
  Palette,
  Plus,
  RotateCcw,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { useExplorerStore } from "../store/explorerStore";
import type {
  GestureActionId,
  GestureBinding,
  ShortcutActionId,
  ThemeMode,
} from "../types";
import {
  DEFAULT_SHORTCUTS,
  formatKeyboardEventToCombo,
  GESTURE_ACTION_LABELS,
  patternToArrows,
  SHORTCUT_ACTION_LABELS,
} from "../utils";
import { useModalA11y } from "../utils/useModalA11y";

const ALL_ACTIONS = Object.keys(GESTURE_ACTION_LABELS) as GestureActionId[];
const ALL_SHORTCUT_ACTIONS = Object.keys(
  SHORTCUT_ACTION_LABELS
) as ShortcutActionId[];
type SettingsTab = "appearance" | "gestures" | "shortcuts";

const FIXED_SHORTCUTS: { keys: string; desc: string }[] = [
  { keys: "Ctrl + 1〜4", desc: "1〜4画面分割レイアウト" },
  { keys: "Alt + 1〜4", desc: "ペイン 1〜4 へ直接フォーカス移動" },
  { keys: "Ctrl + Tab", desc: "次のタブへ切替" },
  { keys: "Ctrl + Z / Y", desc: "ファイル操作を元に戻す / やり直し" },
  { keys: "Ctrl + F", desc: "フィルタ / サブフォルダー再帰検索（modified:>7d / content:語句）" },
  { keys: "F2", desc: "名前変更（複数選択時は一括リネーム）" },
  { keys: "Del / Shift+Del", desc: "ゴミ箱へ移動 / 完全削除" },
  { keys: "余白ドラッグ", desc: "矩形ドラッグで複数項目を範囲選択" },
  { keys: "余白ダブルクリック", desc: "一つ上のフォルダーへ移動（元の位置を選択復元）" },
  { keys: "Alt + 右クリック", desc: "SwiftExplorer 独自メニュー（ZIP・反対ペイン）" },
  { keys: "左サイドバー ダブルクリック", desc: "フォルダーを新しいタブで開く" },
  { keys: "タブ ダブルクリック", desc: "ロック切替：別フォルダーは新規タブで開く" },
  { keys: "マウス 戻る / 進む", desc: "履歴の戻る / 進む" },
];

export const SettingsModal: React.FC = () => {
  const open = useExplorerStore((s) => s.settingsOpen);
  const setSettingsOpen = useExplorerStore((s) => s.setSettingsOpen);

  const themeMode = useExplorerStore((s) => s.themeMode);
  const setThemeMode = useExplorerStore((s) => s.setThemeMode);
  const listDensity = useExplorerStore((s) => s.listDensity);
  const setListDensity = useExplorerStore((s) => s.setListDensity);
  const showFolderSizes = useExplorerStore((s) => s.showFolderSizes);
  const toggleFolderSizes = useExplorerStore((s) => s.toggleFolderSizes);
  const showSizeBars = useExplorerStore((s) => s.showSizeBars);
  const toggleSizeBars = useExplorerStore((s) => s.toggleSizeBars);
  const showShellOverlays = useExplorerStore((s) => s.showShellOverlays);
  const toggleShellOverlays = useExplorerStore((s) => s.toggleShellOverlays);
  const syncTreeWithPath = useExplorerStore((s) => s.syncTreeWithPath);
  const toggleSyncTreeWithPath = useExplorerStore((s) => s.toggleSyncTreeWithPath);
  const showHidden = useExplorerStore((s) => s.showHidden);
  const toggleHidden = useExplorerStore((s) => s.toggleHidden);

  const gesturesEnabled = useExplorerStore((s) => s.gesturesEnabled);
  const setGesturesEnabled = useExplorerStore((s) => s.setGesturesEnabled);
  const gestureThreshold = useExplorerStore((s) => s.gestureThreshold);
  const setGestureThreshold = useExplorerStore((s) => s.setGestureThreshold);
  const gestures = useExplorerStore((s) => s.gestures);
  const setGestures = useExplorerStore((s) => s.setGestures);
  const resetGestures = useExplorerStore((s) => s.resetGestures);

  const customShortcuts = useExplorerStore((s) => s.customShortcuts);
  const setCustomShortcut = useExplorerStore((s) => s.setCustomShortcut);
  const resetCustomShortcuts = useExplorerStore((s) => s.resetCustomShortcuts);

  const [tab, setTab] = useState<SettingsTab>("appearance");
  const [newPattern, setNewPattern] = useState("");
  const [newAction, setNewAction] = useState<GestureActionId>("nav.back");
  const [recordingAction, setRecordingAction] = useState<ShortcutActionId | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  useModalA11y(open, modalRef, () => setSettingsOpen(false), {
    suspended: Boolean(recordingAction),
  });

  useEffect(() => {
    if (!recordingAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingAction(null);
        return;
      }
      const combo = formatKeyboardEventToCombo(e);
      if (combo) {
        setCustomShortcut(recordingAction, combo);
        setRecordingAction(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recordingAction, setCustomShortcut]);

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

  const themeOptions: { id: ThemeMode; label: string; icon: React.ReactNode }[] = [
    { id: "light", label: "ライト", icon: <Sun size={18} /> },
    { id: "dark", label: "ダーク", icon: <Moon size={18} /> },
    { id: "system", label: "システム設定", icon: <Monitor size={18} /> },
  ];

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="SwiftExplorer 設定"
      onMouseDown={() => {
        setRecordingAction(null);
        setSettingsOpen(false);
      }}
    >
      <div
        ref={modalRef}
        className="modal-card"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>SwiftExplorer 設定</span>
          <button
            type="button"
            className="nav-ghost-btn"
            aria-label="設定を閉じる"
            onClick={() => {
              setRecordingAction(null);
              setSettingsOpen(false);
            }}
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-tabs">
          <button
            type="button"
            className={`modal-tab-btn${tab === "appearance" ? " active" : ""}`}
            onClick={() => setTab("appearance")}
          >
            <Palette size={14} />
            <span>外観・表示</span>
          </button>
          <button
            type="button"
            className={`modal-tab-btn${tab === "gestures" ? " active" : ""}`}
            onClick={() => setTab("gestures")}
          >
            <MousePointerClick size={14} />
            <span>マウスジェスチャ</span>
          </button>
          <button
            type="button"
            className={`modal-tab-btn${tab === "shortcuts" ? " active" : ""}`}
            onClick={() => setTab("shortcuts")}
          >
            <Keyboard size={14} />
            <span>ショートカット</span>
          </button>
        </div>

        <div className="modal-body">
          {tab === "appearance" && (
            <>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ fontWeight: 600, fontSize: 12 }}>カラーテーマ</span>
                <div className="theme-cards-grid">
                  {themeOptions.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`theme-card-btn${
                        themeMode === opt.id ? " active" : ""
                      }`}
                      onClick={() => setThemeMode(opt.id)}
                    >
                      {opt.icon}
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-row-card">
                <div>
                  <div style={{ fontWeight: 600 }}>リスト行の密度</div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    標準（26px・視認性重視）とコンパクト（22px・情報量重視）を切替
                  </div>
                </div>
                <div className="tabgroup-bar">
                  <button
                    type="button"
                    className={`tabgroup-pill${
                      listDensity === "comfortable" ? " active" : ""
                    }`}
                    onClick={() => setListDensity("comfortable")}
                  >
                    標準
                  </button>
                  <button
                    type="button"
                    className={`tabgroup-pill${
                      listDensity === "compact" ? " active" : ""
                    }`}
                    onClick={() => setListDensity("compact")}
                  >
                    コンパクト
                  </button>
                </div>
              </div>

              <div className="settings-row-card">
                <div>
                  <div style={{ fontWeight: 600 }}>左サイドバーで開いているフォルダーを追跡</div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    開いているフォルダーに合わせて左サイドバーのツリーを自動展開します
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={syncTreeWithPath}
                  className={`toggle-switch${syncTreeWithPath ? " on" : ""}`}
                  onClick={toggleSyncTreeWithPath}
                />
              </div>

              <div className="settings-row-card">
                <div>
                  <div style={{ fontWeight: 600 }}>フォルダーサイズの非同期表示</div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    並列スキャンで各フォルダーの合計容量を自動計測・表示します
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showFolderSizes}
                  className={`toggle-switch${showFolderSizes ? " on" : ""}`}
                  onClick={toggleFolderSizes}
                />
              </div>

              <div className="settings-row-card">
                <div>
                  <div style={{ fontWeight: 600 }}>相対サイズバー表示</div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    サイズ列に相対的な容量バーを背景表示し、大きい項目を一目で把握します
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showSizeBars}
                  className={`toggle-switch${showSizeBars ? " on" : ""}`}
                  onClick={toggleSizeBars}
                />
              </div>

              <div className="settings-row-card">
                <div>
                  <div style={{ fontWeight: 600 }}>
                    シェル オーバーレイアイコン (TortoiseGit / OneDrive 等)
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    Windows に登録された外部ツールのオーバーレイアイコンや個別アイコンを表示します
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showShellOverlays}
                  className={`toggle-switch${showShellOverlays ? " on" : ""}`}
                  onClick={toggleShellOverlays}
                />
              </div>

              <div className="settings-row-card">
                <div>
                  <div style={{ fontWeight: 600 }}>隠しファイル・フォルダーを表示</div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    隠し属性の項目を半透明で一覧に表示します
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showHidden}
                  className={`toggle-switch${showHidden ? " on" : ""}`}
                  onClick={toggleHidden}
                />
              </div>
            </>
          )}

          {tab === "gestures" && (
            <>
              <div className="settings-row-card">
                <div>
                  <div style={{ fontWeight: 600 }}>
                    右ドラッグ マウスジェスチャを有効化
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    右ボタンを押したまま上下左右（U / D / L / R）に動かして操作します
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={gesturesEnabled}
                  className={`toggle-switch${gesturesEnabled ? " on" : ""}`}
                  onClick={() => setGesturesEnabled(!gesturesEnabled)}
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
                  style={{ accentColor: "var(--accent)" }}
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
                  style={{ height: 25, fontSize: 11.5 }}
                  onClick={resetGestures}
                >
                  <RotateCcw size={12} />
                  初期値に戻す
                </button>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                {gestures.map((g, idx) => (
                  <div key={idx} className="gesture-row">
                    <input
                      className="text-input"
                      style={{ fontFamily: "var(--font-mono)" }}
                      value={g.pattern}
                      onChange={(e) =>
                        updateRow(idx, {
                          pattern: sanitizePattern(e.target.value),
                        })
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
                        updateRow(idx, {
                          action: e.target.value as GestureActionId,
                        })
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
                      <Trash2 size={13} color="var(--danger)" />
                    </button>
                  </div>
                ))}
              </div>

              <div
                className="gesture-row"
                style={{ paddingTop: 8, borderTop: "1px solid var(--border)" }}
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
                  onChange={(e) =>
                    setNewAction(e.target.value as GestureActionId)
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
                  title="追加"
                  onClick={addRow}
                >
                  <Plus size={14} color="var(--accent)" />
                </button>
              </div>
            </>
          )}

          {tab === "shortcuts" && (
            <>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <span style={{ fontWeight: 600, fontSize: 12 }}>
                  カスタム可能なショートカット（キーボタンをクリックして入力）
                </span>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 24, fontSize: 11 }}
                  onClick={() => {
                    setRecordingAction(null);
                    resetCustomShortcuts();
                  }}
                >
                  <RotateCcw size={12} />
                  初期値に戻す
                </button>
              </div>

              <div className="shortcut-grid">
                {ALL_SHORTCUT_ACTIONS.map((act) => {
                  const isRec = recordingAction === act;
                  const cur = customShortcuts[act] || DEFAULT_SHORTCUTS[act];
                  const isModified = Boolean(
                    customShortcuts[act] &&
                      customShortcuts[act] !== DEFAULT_SHORTCUTS[act]
                  );
                  return (
                    <div key={act} className="shortcut-item">
                      <span>{SHORTCUT_ACTION_LABELS[act]}</span>
                      <button
                        type="button"
                        className={`shortcut-key-btn${isRec ? " recording" : ""}${
                          isModified ? " modified" : ""
                        }`}
                        title="クリックして新しいキーを押してください（Esc で中止）"
                        onClick={() => setRecordingAction(isRec ? null : act)}
                      >
                        {isRec ? "キーを入力..." : cur}
                      </button>
                    </div>
                  );
                })}
              </div>

              <div style={{ fontWeight: 600, fontSize: 12, marginTop: 6 }}>
                基本操作・固定ショートカット
              </div>
              <div className="shortcut-grid">
                {FIXED_SHORTCUTS.map((sc) => (
                  <div key={sc.keys} className="shortcut-item">
                    <span>{sc.desc}</span>
                    <kbd>{sc.keys}</kbd>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setRecordingAction(null);
              setSettingsOpen(false);
            }}
          >
            完了
          </button>
        </div>
      </div>
    </div>
  );
};
