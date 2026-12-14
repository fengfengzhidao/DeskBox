import React from "react";

interface MarkdownViewProps {
  content: string;
  className?: string;
  onOpenLink?: (url: string) => void;
}

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(url.trim());
}

/**
 * 解析行内 Markdown：行内代码、链接、粗体、斜体、删除线、自动链接。
 * 纯 React 节点输出，不使用 dangerouslySetInnerHTML。
 */
function renderInline(
  text: string,
  onOpenLink?: (url: string) => void,
  keyPrefix = "in"
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // 按优先级依次匹配：行内代码、Markdown链接、粗体(**/** 或 __/__)、删除线、斜体、裸 URL
  const tokenRegex =
    /(`[^`\n]+`)|(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))|(\*\*([^*\n]+?)\*\*)|(__([^_\n]+?)__)|(~~([^~\n]+?)~~)|(\*([^*\n]+?)\*)|(https?:\/\/[^\s<>)"]+)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const key = `${keyPrefix}-${tokenIdx++}`;

    if (match[1]) {
      // `code`
      nodes.push(
        <code key={key} className="md-inline-code">
          {match[1].slice(1, -1)}
        </code>
      );
    } else if (match[2]) {
      // [label](url)
      const label = match[3];
      const url = match[4];
      nodes.push(renderLink(label, url, key, onOpenLink));
    } else if (match[5]) {
      // **bold**
      nodes.push(
        <strong key={key}>
          {renderInline(match[6].trim(), onOpenLink, `${key}-b`)}
        </strong>
      );
    } else if (match[7]) {
      // __bold__
      nodes.push(
        <strong key={key}>
          {renderInline(match[8].trim(), onOpenLink, `${key}-b2`)}
        </strong>
      );
    } else if (match[9]) {
      // ~~del~~
      nodes.push(
        <del key={key}>
          {renderInline(match[10], onOpenLink, `${key}-d`)}
        </del>
      );
    } else if (match[11]) {
      // *italic*
      nodes.push(
        <em key={key}>
          {renderInline(match[12], onOpenLink, `${key}-i`)}
        </em>
      );
    } else if (match[13]) {
      // bare https://...
      const rawUrl = match[13];
      // 去除末尾误粘连的标点
      const cleaned = rawUrl.replace(/[.,;:!?。，；：！？]+$/, "");
      const trailing = rawUrl.slice(cleaned.length);
      nodes.push(renderLink(cleaned, cleaned, key, onOpenLink));
      if (trailing) {
        nodes.push(trailing);
      }
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function renderLink(
  label: string,
  url: string,
  key: string,
  onOpenLink?: (url: string) => void
): React.ReactNode {
  if (!isSafeHttpUrl(url)) {
    return <span key={key}>{label}</span>;
  }
  return (
    <a
      key={key}
      href={url}
      className="md-link"
      title={url}
      onClick={(e) => {
        e.preventDefault();
        if (onOpenLink) {
          onOpenLink(url);
        } else {
          window.open(url, "_blank", "noopener,noreferrer");
        }
      }}
    >
      {label}
    </a>
  );
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  className = "",
  onOpenLink,
}) => {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 空行
    if (!trimmed) {
      i++;
      continue;
    }

    // 围栏代码块 ```
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // 跳过闭合 ```
      blocks.push(
        <pre key={`b-${blockIdx++}`} className="md-code-block" data-lang={lang || undefined}>
          <code>{codeLines.join("\n")}</code>
        </pre>
      );
      continue;
    }

    // 分隔线 --- / *** / ___
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`b-${blockIdx++}`} className="md-hr" />);
      i++;
      continue;
    }

    // 标题 # ~ ######
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].replace(/\s+#+\s*$/, "");
      const key = `b-${blockIdx++}`;
      const children = renderInline(headingText, onOpenLink, key);
      const Tag = `h${Math.min(level, 6)}` as keyof JSX.IntrinsicElements;
      blocks.push(
        <Tag key={key} className={`md-h md-h${level}`}>
          {children}
        </Tag>
      );
      i++;
      continue;
    }

    // 引用块 >
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      const key = `b-${blockIdx++}`;
      blocks.push(
        <blockquote key={key} className="md-blockquote">
          {quoteLines.map((ql, idx) => (
            <p key={`${key}-q-${idx}`}>
              {renderInline(ql, onOpenLink, `${key}-q-${idx}`)}
            </p>
          ))}
        </blockquote>
      );
      continue;
    }

    // 无序列表 - / * / +
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: { text: string; nested: boolean }[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const m = lines[i].match(/^(\s*)[-*+]\s+(.*)$/);
        if (m) {
          items.push({
            nested: m[1].length >= 2,
            text: m[2],
          });
        }
        i++;
      }
      const key = `b-${blockIdx++}`;
      blocks.push(
        <ul key={key} className="md-list md-ul">
          {items.map((item, idx) => (
            <li
              key={`${key}-li-${idx}`}
              className={item.nested ? "md-li-nested" : undefined}
            >
              {renderInline(item.text, onOpenLink, `${key}-li-${idx}`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // 有序列表 1.
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: { text: string; nested: boolean }[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const m = lines[i].match(/^(\s*)\d+\.\s+(.*)$/);
        if (m) {
          items.push({
            nested: m[1].length >= 2,
            text: m[2],
          });
        }
        i++;
      }
      const key = `b-${blockIdx++}`;
      blocks.push(
        <ol key={key} className="md-list md-ol">
          {items.map((item, idx) => (
            <li
              key={`${key}-oli-${idx}`}
              className={item.nested ? "md-li-nested" : undefined}
            >
              {renderInline(item.text, onOpenLink, `${key}-oli-${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // 普通段落（合并连续的非块级行）
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        curTrim.startsWith("```") ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim) ||
        /^#{1,6}\s+/.test(curTrim) ||
        curTrim.startsWith(">") ||
        /^\s*[-*+]\s+/.test(cur) ||
        /^\s*\d+\.\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(curTrim);
      i++;
    }
    const key = `b-${blockIdx++}`;
    blocks.push(
      <p key={key} className="md-p">
        {paraLines.map((pl, idx) => (
          <React.Fragment key={`${key}-p-${idx}`}>
            {idx > 0 && <br />}
            {renderInline(pl, onOpenLink, `${key}-p-${idx}`)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return <div className={`md-view ${className}`.trim()}>{blocks}</div>;
};
