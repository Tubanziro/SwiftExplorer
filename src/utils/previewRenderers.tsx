import React from "react";

const CODE_KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "switch",
  "case", "break", "continue", "import", "export", "from", "default", "type", "interface",
  "class", "extends", "implements", "new", "async", "await", "try", "catch", "finally",
  "throw", "true", "false", "null", "undefined", "void", "typeof", "in", "of", "as",
  "fn", "pub", "mod", "use", "struct", "enum", "impl", "trait", "match", "mut", "ref",
  "self", "Self", "crate", "super", "where", "unsafe", "move", "loop", "Some", "None",
  "Ok", "Err", "def", "elif", "lambda", "with", "yield", "pass", "None", "True", "False",
  "SELECT", "FROM", "WHERE", "INSERT", "INTO", "UPDATE", "DELETE", "CREATE", "TABLE",
  "JOIN", "ON", "ORDER", "BY", "GROUP", "LIMIT", "AND", "OR", "NOT", "AS",
]);

type TokenKind = "plain" | "comment" | "string" | "keyword" | "number" | "key";

interface CodeToken {
  kind: TokenKind;
  text: string;
}

const TOKEN_RE =
  /(\/\/.*$|#.*$|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/gm;

function tokenizeLine(line: string, isJson: boolean): CodeToken[] {
  const tokens: CodeToken[] = [];
  let lastIdx = 0;
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(line)) !== null) {
    if (m.index > lastIdx) {
      tokens.push({ kind: "plain", text: line.slice(lastIdx, m.index) });
    }
    const raw = m[0];
    let kind: TokenKind = "plain";
    if (raw.startsWith("//") || raw.startsWith("#") || raw.startsWith("/*")) {
      kind = "comment";
    } else if (raw.startsWith("\"") || raw.startsWith("'") || raw.startsWith("`")) {
      const rest = line.slice(m.index + raw.length).trimStart();
      kind = isJson && rest.startsWith(":") ? "key" : "string";
    } else if (/^\d/.test(raw)) {
      kind = "number";
    } else if (CODE_KEYWORDS.has(raw) || CODE_KEYWORDS.has(raw.toUpperCase())) {
      kind = "keyword";
    }
    tokens.push({ kind, text: raw });
    lastIdx = m.index + raw.length;
  }
  if (lastIdx < line.length) {
    tokens.push({ kind: "plain", text: line.slice(lastIdx) });
  }
  return tokens;
}

export const HighlightedCode: React.FC<{ text: string; ext: string }> = React.memo(
  ({ text, ext }) => {
    const isJson = ext === "json" || ext === "jsonc";
    const lines = text.split(/\r?\n/);
    const maxHighlightLines = 800;

    return (
      <pre className="quick-preview-code">
        {lines.map((line, i) => {
          if (i >= maxHighlightLines) {
            return (
              <div key={i} className="code-line">
                <span className="code-ln">{i + 1}</span>
                <span>{line}</span>
              </div>
            );
          }
          const tokens = tokenizeLine(line, isJson);
          return (
            <div key={i} className="code-line">
              <span className="code-ln">{i + 1}</span>
              <span>
                {tokens.map((tok, ti) =>
                  tok.kind === "plain" ? (
                    <React.Fragment key={ti}>{tok.text}</React.Fragment>
                  ) : (
                    <span key={ti} className={`tok-${tok.kind}`}>
                      {tok.text}
                    </span>
                  )
                )}
              </span>
            </div>
          );
        })}
      </pre>
    );
  }
);

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\(([^)]+)\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("`")) {
      nodes.push(
        <code key={key++} className="md-inline-code">
          {tok.slice(1, -1)}
        </code>
      );
    } else if (tok.startsWith("**")) {
      nodes.push(<strong key={key++}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("*")) {
      nodes.push(<em key={key++}>{tok.slice(1, -1)}</em>);
    } else if (m[2] && m[3]) {
      nodes.push(
        <span key={key++} className="md-link" title={m[3]}>
          {m[2]}
        </span>
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export const MarkdownPreview: React.FC<{ text: string }> = React.memo(({ text }) => {
  const lines = text.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trimStart().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(
        <div key={key++} className="md-code-block">
          {lang && <div className="md-code-lang">{lang}</div>}
          <HighlightedCode text={codeLines.join("\n")} ext={lang} />
        </div>
      );
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    // Headings
    const hMatch = /^(#{1,4})\s+(.*)$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      blocks.push(
        <div key={key++} className={`md-h md-h${level}`}>
          {renderInlineMarkdown(hMatch[2])}
        </div>
      );
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      blocks.push(<hr key={key++} className="md-hr" />);
      i++;
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith(">")) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote key={key++} className="md-quote">
          {quoteLines.map((ql, qi) => (
            <div key={qi}>{renderInlineMarkdown(ql)}</div>
          ))}
        </blockquote>
      );
      continue;
    }

    // Bullet list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={key++} className="md-list">
          {items.map((it, idx) => (
            <li key={idx}>{renderInlineMarkdown(it)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Numbered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={key++} className="md-list">
          {items.map((it, idx) => (
            <li key={idx}>{renderInlineMarkdown(it)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trimStart().startsWith("```") &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !lines[i].trimStart().startsWith(">") &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={key++} className="md-p">
        {renderInlineMarkdown(para.join(" "))}
      </p>
    );
  }

  return <div className="md-preview-body">{blocks}</div>;
});
