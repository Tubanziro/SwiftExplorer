import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Clock,
  CopyPlus,
  Replace,
  SkipForward,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useExplorerStore } from "../store/explorerStore";
import type { ConflictPolicy } from "../types";
import { formatBytes, formatDate } from "../utils";
import { useModalA11y } from "../utils/useModalA11y";

export const ConflictModal: React.FC = () => {
  const prompt = useExplorerStore((s) => s.conflictPrompt);
  const resolveConflictPrompt = useExplorerStore((s) => s.resolveConflictPrompt);

  const [perItem, setPerItem] = useState<Record<string, ConflictPolicy>>({});
  const cardRef = useRef<HTMLDivElement>(null);

  useModalA11y(Boolean(prompt), cardRef, () => resolveConflictPrompt(null));

  useEffect(() => {
    setPerItem({});
  }, [prompt]);

  if (!prompt) return null;

  const verb = prompt.isMove ? "移動" : "コピー";
  const hasPerItem = Object.keys(perItem).length > 0;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="同名項目の競合解決"
      onMouseDown={() => resolveConflictPrompt(null)}
    >
      <div
        ref={cardRef}
        className="modal-card conflict-card"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <AlertTriangle size={15} color="var(--warning)" />
            <span>同名の項目が存在します ({prompt.conflicts.length} 件)</span>
          </span>
          <button
            type="button"
            className="nav-ghost-btn"
            aria-label="閉じる"
            onClick={() => resolveConflictPrompt(null)}
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ gap: 10 }}>
          <div style={{ fontSize: 12.5, color: "var(--text-sub)" }}>
            {verb}先 <strong>{prompt.destDir}</strong> に同名の項目が見つかりました。一括処理、または各行で個別動作を選択してください。
          </div>

          <div className="conflict-list">
            {prompt.conflicts.slice(0, 30).map((c) => {
              const srcNewer = c.srcModifiedMs > c.dstModifiedMs + 1000;
              const dstNewer = c.dstModifiedMs > c.srcModifiedMs + 1000;
              const chosen = perItem[c.srcPath] ?? "";
              return (
                <div key={c.dstPath} className="conflict-item">
                  <div className="conflict-item-top">
                    <div className="conflict-item-name" title={c.name}>
                      {c.name}
                      {srcNewer && (
                        <span className="cmp-badge cmp-newer" style={{ marginLeft: 6 }}>
                          元が新しい
                        </span>
                      )}
                      {dstNewer && (
                        <span className="cmp-badge cmp-older" style={{ marginLeft: 6 }}>
                          先が新しい
                        </span>
                      )}
                    </div>
                    <select
                      className="select-input conflict-item-select"
                      value={chosen}
                      onChange={(e) => {
                        const val = e.target.value as ConflictPolicy | "";
                        setPerItem((prev) => {
                          const next = { ...prev };
                          if (!val) delete next[c.srcPath];
                          else next[c.srcPath] = val;
                          return next;
                        });
                      }}
                    >
                      <option value="">一括方針に従う</option>
                      <option value="overwrite">上書き</option>
                      <option value="overwrite_newer">新しい場合のみ上書き</option>
                      <option value="skip">スキップ</option>
                      <option value="rename">別名保存</option>
                    </select>
                  </div>
                  <div className="conflict-item-diff">
                    <span>
                      元: {c.isDir ? "フォルダー" : formatBytes(c.srcSize)} (
                      {formatDate(c.srcModifiedMs) || "—"})
                    </span>
                    <span>
                      先: {c.isDir ? "フォルダー" : formatBytes(c.dstSize)} (
                      {formatDate(c.dstModifiedMs) || "—"})
                    </span>
                  </div>
                </div>
              );
            })}
            {prompt.conflicts.length > 30 && (
              <div style={{ fontSize: 11.5, color: "var(--text-muted)", padding: "4px 6px" }}>
                ほか {prompt.conflicts.length - 30} 件...
              </div>
            )}
          </div>

          <div className="conflict-actions">
            <button
              type="button"
              className="conflict-choice-btn"
              onClick={() =>
                resolveConflictPrompt({
                  policy: "overwrite_newer",
                  itemPolicies: hasPerItem ? perItem : undefined,
                })
              }
            >
              <Clock size={16} color="var(--accent)" />
              <div>
                <div style={{ fontWeight: 600 }}>新しいファイルのみ上書きする</div>
                <div className="conflict-choice-sub">
                  更新日時が新しい場合だけ上書きし、それ以外はスキップします
                </div>
              </div>
            </button>

            <button
              type="button"
              className="conflict-choice-btn"
              onClick={() =>
                resolveConflictPrompt({
                  policy: "overwrite",
                  itemPolicies: hasPerItem ? perItem : undefined,
                })
              }
            >
              <Replace size={16} color="var(--warning)" />
              <div>
                <div style={{ fontWeight: 600 }}>すべて置き換える（上書き）</div>
                <div className="conflict-choice-sub">
                  コピー先の同名項目を上書きします
                </div>
              </div>
            </button>

            <button
              type="button"
              className="conflict-choice-btn"
              onClick={() =>
                resolveConflictPrompt({
                  policy: "skip",
                  itemPolicies: hasPerItem ? perItem : undefined,
                })
              }
            >
              <SkipForward size={16} color="var(--text-sub)" />
              <div>
                <div style={{ fontWeight: 600 }}>重複項目をスキップする</div>
                <div className="conflict-choice-sub">
                  既存のファイルを残し、重複していない項目のみ{verb}します
                </div>
              </div>
            </button>

            <button
              type="button"
              className="conflict-choice-btn"
              onClick={() =>
                resolveConflictPrompt({
                  policy: "rename",
                  itemPolicies: hasPerItem ? perItem : undefined,
                })
              }
            >
              <CopyPlus size={16} color="var(--success)" />
              <div>
                <div style={{ fontWeight: 600 }}>両方のファイルを残す（別名保存）</div>
                <div className="conflict-choice-sub">
                  「 - コピー」を付けて安全に保存します
                </div>
              </div>
            </button>
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: "space-between" }}>
          {hasPerItem ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                resolveConflictPrompt({
                  policy: "skip",
                  itemPolicies: perItem,
                })
              }
            >
              <SlidersHorizontal size={13} />
              <span>個別設定を適用（未指定はスキップ）</span>
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            className="btn"
            onClick={() => resolveConflictPrompt(null)}
          >
            キャンセル
          </button>
        </div>
      </div>
    </div>
  );
};
