import type { ReactNode } from 'react';

const INLINE_PATTERN =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\((?:https?:\/\/)[^)\s]+\))/g;

interface SafeBodyProps {
  readonly body: string;
  readonly format: 'markdown' | 'text';
}

/**
 * Renders a deliberately small Markdown subset to React nodes. No HTML string
 * ever reaches the DOM, so message bodies cannot inject markup or scripts.
 */
export function SafeBody({ body, format }: SafeBodyProps) {
  if (format === 'text') {
    return <span className="plain-body">{body}</span>;
  }
  const blocks = parseBlocks(body);
  if (blocks.length === 0) {
    return <span className="plain-body">{body}</span>;
  }
  return <>{blocks.map((block, index) => renderBlock(block, index))}</>;
}

type Block =
  | { readonly kind: 'code'; readonly language: string; readonly text: string }
  | { readonly kind: 'list'; readonly items: readonly string[] }
  | { readonly kind: 'quote'; readonly text: string }
  | { readonly kind: 'paragraph'; readonly text: string };

function parseBlocks(body: string): Block[] {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim().startsWith('```')) {
      const language = line.trim().slice(3).trim();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? '').trim().startsWith('```')) {
        code.push(lines[index] ?? '');
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ kind: 'code', language, text: code.join('\n') });
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^\s*[-*]\s+/, ''));
        index += 1;
      }
      blocks.push({ kind: 'list', items });
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index] ?? '')) {
        quoted.push((lines[index] ?? '').replace(/^\s*>\s?/, ''));
        index += 1;
      }
      blocks.push({ kind: 'quote', text: quoted.join('\n') });
      continue;
    }
    if (line.trim() === '') {
      index += 1;
      continue;
    }
    const paragraph: string[] = [];
    while (
      index < lines.length &&
      (lines[index] ?? '').trim() !== '' &&
      !(lines[index] ?? '').trim().startsWith('```') &&
      !/^\s*[-*]\s+/.test(lines[index] ?? '') &&
      !/^\s*>\s?/.test(lines[index] ?? '')
    ) {
      paragraph.push(lines[index] ?? '');
      index += 1;
    }
    blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
  }

  return blocks;
}

function renderBlock(block: Block, index: number): ReactNode {
  if (block.kind === 'code') {
    return (
      <pre className="md-code" key={`code-${String(index)}`}>
        {block.language === '' ? null : (
          <span className="md-code-language">{block.language}</span>
        )}
        <code>{block.text}</code>
      </pre>
    );
  }
  if (block.kind === 'list') {
    return (
      <ul className="md-list" key={`list-${String(index)}`}>
        {block.items.map((item, itemIndex) => (
          <li key={`item-${String(itemIndex)}`}>{renderInline(item)}</li>
        ))}
      </ul>
    );
  }
  if (block.kind === 'quote') {
    return (
      <blockquote className="md-quote" key={`quote-${String(index)}`}>
        {renderInline(block.text)}
      </blockquote>
    );
  }
  return (
    <p className="md-paragraph" key={`p-${String(index)}`}>
      {block.text.split('\n').map((line, lineIndex) => (
        <span key={`line-${String(lineIndex)}`}>
          {lineIndex === 0 ? null : <br />}
          {renderInline(line)}
        </span>
      ))}
    </p>
  );
}

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  const pattern = new RegExp(INLINE_PATTERN.source, 'g');
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0];
    const key = `inline-${String(match.index)}`;
    if (token.startsWith('`')) {
      nodes.push(
        <code className="md-inline-code" key={key}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (link === null) {
        nodes.push(token);
      } else {
        nodes.push(
          <a
            key={key}
            className="md-link"
            href={link[2]}
            target="_blank"
            rel="noopener noreferrer"
          >
            {link[1]}
          </a>,
        );
      }
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}
