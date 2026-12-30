import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Pencil, X } from "lucide-react";
import { api } from "../api";
import { useExplorerStore } from "../store/explorerStore";
import { getParentDir, joinPath } from "../utils";
import { buildBatchRenameRows, type CaseMode } from "../utils/batchRename";
import { useModalA11y } from "../utils/useModalA11y";

export const BatchRenameModal: React.FC = () => {
  const entries = useExplorerStore((s) => s.batchRenameEntries);
  const setBatchRenameEntries = useExplorerStore((s) => s.setBatchRenameEntries);
  const recordOperation = useExplorerStore((s) => s.recordOperation);
  const triggerPaneRefresh = useExplorerStore((s) => s.triggerPaneRefresh);
  const pushToast = useExplorerStore((s) => s.pushToast);

  const [findText, setFindText] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [useRegex, setUseRegex] = useState(false);
  const [template, setTemplate] = useState("{name}");
  const [startNum, setStartNum] = useState(1);
  const [caseMode, setCaseMode] = useState<CaseMode>("keep");
  const [extOverride, setExtOverride] = useState("");
  const [busy, setBusy] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  // Reset form fields whenever the modal opens with a new selection
  useEffect(() => {
    if (entries && entries.length > 0) {
      setFindText("");
      setReplaceText("");
      setUseRegex(false);
      setTemplate("{name}");
      setStartNum(1);
      setCaseMode("keep");
      setExtOverride("");
    }
  }, [entries]);

  useModalA11y(Boolean(entries && entries.length > 0), cardRef, () => {
    if (!busy) setBatchRenameEntries(null);
  });

  const previewRows = useMemo(
    () =>
      buildBatchRenameRows(entries ?? [], {
        findText,
        replaceText,
        useRegex,
        template,
        startNum,
        caseMode,
        extOverride,
      }),
    [entries, findText, replaceText, useRegex, template, startNum, caseMode, extOverride]
  );

  if (!entries || entries.length === 0) return null;

  const hasError = previewRows.some((r) => Boolean(r.error));
  const changedRows = previewRows.filter((r) => r.changed);

  const handleApply = async () => {
    if (hasError || changedRows.length === 0 || busy) return;
    setBusy(true);
    try {
      const pairs = changedRows.map((r): [string, string] => [
        r.entry.path,
        joinPath(getParentDir(r.entry.path) ?? "", r.newName),
      ]);

      // Rust's moveExactPairs handles overlapping/cyclic renames and rollback atomically
      await api.moveExactPairs(pairs);

      const parentDir = getParentDir(entries[0].path) ?? "";
      recordOperation({
        kind: "rename",
        label: `一括リネーム (${pairs.length} 件)`,
        detail: parentDir,
        pairs,
        paths: pairs.map(([, d]) => d),
      });
      pushToast(`${changedRows.length} 件の名前を一括変更しました`, "success");
      setBatchRenameEntries(null);
      triggerPaneRefresh();
    } catch (err) {
      pushToast(`一括リネームエラー: ${String(err)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="一括リネーム"
      onMouseDown={() => !busy && setBatchRenameEntries(null)}
    >
      <div
        ref={cardRef}
        className="modal-card batch-rename-card"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Pencil size={15} color="var(--accent)" />
            <span>一括リネーム ({entries.length} 件)</span>
          </span>
          <button
            type="button"
            className="nav-ghost-btn"
            aria-label="閉じる"
            onClick={() => !busy && setBatchRenameEntries(null)}
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ gap: 10 }}>
          <div className="batch-grid">
            <label className="field-label">
              テンプレート（{"{name}"} {"{n}"} {"{nn}"} {"{nnn}"}）
              <input
                className="text-input"
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
                placeholder="{name}_{nn}"
              />
            </label>
            <label className="field-label">
              開始番号
              <input
                type="number"
                className="text-input"
                value={startNum}
                onChange={(e) => setStartNum(Number(e.target.value) || 0)}
              />
            </label>
          </div>

          <div className="batch-grid">
            <label className="field-label">
              検索する文字列
              <input
                className="text-input"
                value={findText}
                onChange={(e) => setFindText(e.target.value)}
                placeholder="置換元の文字列"
              />
            </label>
            <label className="field-label">
              置換後の文字列
              <input
                className="text-input"
                value={replaceText}
                onChange={(e) => setReplaceText(e.target.value)}
                placeholder="置換後（空で削除）"
              />
            </label>
          </div>

          <div className="batch-grid-3">
            <label className="field-label">
              大文字 / 小文字
              <select
                className="select-input"
                value={caseMode}
                onChange={(e) => setCaseMode(e.target.value as CaseMode)}
              >
                <option value="keep">変更しない</option>
                <option value="lower">すべて小文字</option>
                <option value="upper">すべて大文字</option>
                <option value="title">先頭を大文字</option>
              </select>
            </label>

            <label className="field-label">
              拡張子変更（任意）
              <input
                className="text-input"
                value={extOverride}
                onChange={(e) => setExtOverride(e.target.value)}
                placeholder="例: png（空で維持）"
              />
            </label>

            <label
              className="field-label"
              style={{ justifyContent: "flex-end", paddingBottom: 4 }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={useRegex}
                  onChange={(e) => setUseRegex(e.target.checked)}
                />
                <span>正規表現を使用</span>
              </span>
            </label>
          </div>

          <div className="batch-preview-table">
            <div className="batch-preview-hdr">
              <span>変更前</span>
              <span />
              <span>変更後（プレビュー）</span>
            </div>
            <div className="batch-preview-scroll">
              {previewRows.map((r) => (
                <div
                  key={r.entry.path}
                  className={`batch-preview-row${r.error ? " err" : r.changed ? " changed" : ""}`}
                >
                  <span className="truncate" title={r.oldName}>
                    {r.oldName}
                  </span>
                  <ArrowRight size={12} style={{ color: "var(--text-muted)" }} />
                  <span className="truncate" title={r.error ?? r.newName}>
                    {r.error ? (
                      <span style={{ color: "var(--danger)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <AlertTriangle size={12} />
                        {r.error}
                      </span>
                    ) : (
                      r.newName
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: "space-between" }}>
          <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
            変更対象: {changedRows.length} / {entries.length} 件（Ctrl+Z で元に戻せます）
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setBatchRenameEntries(null)}
            >
              キャンセル
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || hasError || changedRows.length === 0}
              onClick={handleApply}
            >
              {busy ? "変更中..." : `${changedRows.length} 件を変更`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
