import type { ReactNode } from 'react';

type MarkdownBlock =
  | { readonly kind: 'code'; readonly language: string; readonly text: string }
  | { readonly kind: 'heading'; readonly level: number; readonly text: string }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly string[] }
  | { readonly kind: 'quote'; readonly text: string }
  | { readonly kind: 'table'; readonly header: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly kind: 'rule' }
  | { readonly kind: 'paragraph'; readonly text: string };

/**
 * A safe, dependency-free Markdown subset for library files. It deliberately
 * emits React nodes instead of HTML, and only http(s) links are activated.
 */
export function MarkdownPreview({ source }: { readonly source: string }) {
  const blocks = parseMarkdown(source);
  if (blocks.length === 0) {
    return <p className="library-md-empty muted">这个文件还没有内容。</p>;
  }
  return (
    <div className="library-markdown">
      {blocks.map((block, index) => renderBlock(block, index))}
    </div>
  );
}

function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      index += 1;
      continue;
    }

    const fence = /^\s*(```|~~~)\s*([^`~]*)$/.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? '```';
      const language = (fence[2] ?? '').trim();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? '').trim().startsWith(marker)) {
        code.push(lines[index] ?? '');
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ kind: 'code', language, text: code.join('\n') });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading !== null) {
      blocks.push({
        kind: 'heading',
        level: (heading[1] ?? '#').length,
        text: heading[2] ?? '',
      });
      index += 1;
      continue;
    }

    if (isRule(line)) {
      blocks.push({ kind: 'rule' });
      index += 1;
      continue;
    }

    if (isTableStart(lines, index)) {
      const header = splitTableRow(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && (lines[index] ?? '').trim() !== '') {
        const rowLine = lines[index] ?? '';
        if (!rowLine.includes('|')) break;
        rows.push(splitTableRow(rowLine));
        index += 1;
      }
      blocks.push({ kind: 'table', header, rows });
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index] ?? '')) {
        quoted.push((lines[index] ?? '').replace(/^\s*>\s?/, ''));
        index += 1;
      }
      blocks.push({ kind: 'quote', text: quoted.join('\n') });
      continue;
    }

    const listMarker = /^\s*([-*+]|\d+[.)])\s+/.exec(line);
    if (listMarker !== null) {
      const ordered = /\d/.test(listMarker[1] ?? '');
      const items: string[] = [];
      while (index < lines.length) {
        const itemLine = lines[index] ?? '';
        const match = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(itemLine);
        if (match === null) break;
        items.push(match[1] ?? '');
        index += 1;
      }
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? '';
      if (current.trim() === '') break;
      if (paragraph.length > 0 && startsBlock(lines, index)) break;
      paragraph.push(current);
      index += 1;
    }
    blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
  }

  return blocks;
}

function startsBlock(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? '';
  return (
    /^\s*(```|~~~)/.test(line) ||
    /^(#{1,6})\s+/.test(line) ||
    /^\s*>/.test(line) ||
    isRule(line) ||
    /^\s*(?:[-*+]|\d+[.)])\s+/.test(line) ||
    isTableStart(lines, index)
  );
}

function isRule(line: string): boolean {
  return /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line);
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? '';
  const next = lines[index + 1] ?? '';
  if (!line.includes('|') || !next.includes('|')) return false;
  const cells = splitTableRow(next);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function renderBlock(block: MarkdownBlock, index: number): ReactNode {
  const key = `block-${String(index)}`;
  if (block.kind === 'code') {
    return (
      <pre className="library-md-code" key={key}>
        {block.language === '' ? null : (
          <span className="library-md-code-lang">{block.language}</span>
        )}
        <code>{block.text}</code>
      </pre>
    );
  }
  if (block.kind === 'heading') {
    const Tag = (`h${String(Math.min(block.level, 4))}`) as 'h1' | 'h2' | 'h3' | 'h4';
    return (
      <Tag className="library-md-heading" key={key}>
        {renderInline(block.text, key)}
      </Tag>
    );
  }
  if (block.kind === 'list') {
    const ListTag = block.ordered ? 'ol' : 'ul';
    return (
      <ListTag className="library-md-list" key={key}>
        {block.items.map((item, itemIndex) => (
          <li key={`${key}-item-${String(itemIndex)}`}>
            {renderInline(item, `${key}-item-${String(itemIndex)}`)}
          </li>
        ))}
      </ListTag>
    );
  }
  if (block.kind === 'quote') {
    return (
      <blockquote className="library-md-quote" key={key}>
        {renderInline(block.text, key)}
      </blockquote>
    );
  }
  if (block.kind === 'table') {
    return (
      <div className="library-md-table-wrap" key={key}>
        <table className="library-md-table">
          <thead>
            <tr>
              {block.header.map((cell, cellIndex) => (
                <th key={`${key}-h-${String(cellIndex)}`}>
                  {renderInline(cell, `${key}-h-${String(cellIndex)}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={`${key}-r-${String(rowIndex)}`}>
                {block.header.map((_, cellIndex) => (
                  <td key={`${key}-c-${String(rowIndex)}-${String(cellIndex)}`}>
                    {renderInline(
                      row[cellIndex] ?? '',
                      `${key}-c-${String(rowIndex)}-${String(cellIndex)}`,
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (block.kind === 'rule') return <hr className="library-md-rule" key={key} />;
  return (
    <p className="library-md-paragraph" key={key}>
      {renderInline(block.text, key)}
    </p>
  );
}

const INLINE_PATTERN =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|!\[[^\]\n]*\]\(https?:\/\/[^)\s]+\)|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s<>]+)/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  const pattern = new RegExp(INLINE_PATTERN.source, 'g');

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0];
    const key = `${keyPrefix}-inline-${String(match.index)}`;
    if (token.startsWith('`')) {
      nodes.push(
        <code className="library-md-inline-code" key={key}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('~~')) {
      nodes.push(<del key={key}>{token.slice(2, -2)}</del>);
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('![')) {
      const image = /^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (image === null) {
        nodes.push(token);
      } else {
        nodes.push(
          <a
            key={key}
            className="library-md-link"
            href={image[2]}
            target="_blank"
            rel="noopener noreferrer"
          >
            {image[1] === '' ? '图片' : `图片：${image[1]}`}
          </a>,
        );
      }
    } else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (link === null) {
        nodes.push(token);
      } else {
        nodes.push(
          <a
            key={key}
            className="library-md-link"
            href={link[2]}
            target="_blank"
            rel="noopener noreferrer"
          >
            {link[1]}
          </a>,
        );
      }
    } else {
      const trimmed = token.replace(/[.,;:!?]+$/, '');
      const trailing = token.slice(trimmed.length);
      nodes.push(
        <a
          key={key}
          className="library-md-link"
          href={trimmed}
          target="_blank"
          rel="noopener noreferrer"
        >
          {trimmed}
        </a>,
      );
      if (trailing !== '') nodes.push(trailing);
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}
