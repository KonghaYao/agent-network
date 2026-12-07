import { memo, type ComponentPropsWithoutRef } from 'react';
import ReactMarkdown, { type Components, type UrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ChatMessage } from '../api/types';
import { remarkMentionHighlight, splitMentionSegments } from '../lib/mention-markdown';

interface MessageBodyProps {
  readonly message: ChatMessage;
}

const ALLOWED_URL = /^(https?:\/\/|mailto:)/i;

/** Links only; images are rendered as links so no remote pixels are fetched. */
const safeUrl: UrlTransform = (url) => {
  const trimmed = url.trim();
  return ALLOWED_URL.test(trimmed) ? trimmed : '';
};

function mentionNames(message: ChatMessage): string[] {
  return message.targets.filter((target) => target.mention).map((target) => target.displayName);
}

function PlainText({ text, names }: { readonly text: string; readonly names: readonly string[] }) {
  if (text.trim().length === 0) {
    return <p className="text-[13px] text-muted-foreground italic">（空消息）</p>;
  }
  return (
    <p className="text-[13px] leading-relaxed break-words whitespace-pre-wrap">
      {splitMentionSegments(text, names).map((segment, index) =>
        segment.mention ? (
          <span
            key={`${String(index)}-${segment.text}`}
            className="font-semibold underline decoration-dotted underline-offset-2"
          >
            {segment.text}
          </span>
        ) : (
          <span key={`${String(index)}-text`}>{segment.text}</span>
        ),
      )}
    </p>
  );
}

function SafeLink({
  children,
  href,
  node: _node,
  ...props
}: ComponentPropsWithoutRef<'a'> & { readonly node?: unknown }) {
  if (href === undefined || href.length === 0) return <span>{children}</span>;
  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium break-all underline underline-offset-2"
    >
      {children}
    </a>
  );
}

const markdownComponents: Components = {
  p: ({ children }) => (
    <p className="text-[13px] leading-relaxed break-words [&:not(:first-child)]:mt-2">{children}</p>
  ),
  a: SafeLink,
  ul: ({ children }) => (
    <ul className="my-1 list-disc space-y-0.5 pl-5 text-[13px] leading-relaxed">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="my-1 list-decimal space-y-0.5 pl-5 text-[13px] leading-relaxed">{children}</ol>
  ),
  li: ({ children }) => <li className="break-words">{children}</li>,
  h1: ({ children }) => <h1 className="mt-2 text-base font-semibold">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-2 text-sm font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-2 text-[13px] font-semibold">{children}</h3>,
  blockquote: ({ children }) => (
    <blockquote className="my-1 border-l-2 border-foreground/20 pl-2 text-[13px] italic">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-2 border-foreground/20" />,
  pre: ({ children }) => (
    <pre className="my-1.5 max-w-full overflow-x-auto rounded-lg bg-foreground/10 p-2 text-[12px] leading-relaxed">
      {children}
    </pre>
  ),
  code: ({ className, children, node: _node, ...props }) => (
    <code
      {...props}
      className={`rounded bg-foreground/10 px-1 py-0.5 font-mono text-[12px] ${className ?? ''}`}
    >
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="my-1.5 max-w-full overflow-x-auto">
      <table className="border-collapse text-[12px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-foreground/20 px-2 py-1 text-left font-semibold">{children}</th>
  ),
  td: ({ children }) => <td className="border border-foreground/20 px-2 py-1">{children}</td>,
  img: ({ alt, src }) =>
    src === undefined || src.length === 0 ? (
      <span className="text-[12px] italic">[图片]</span>
    ) : (
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        className="text-[12px] underline underline-offset-2"
      >
        [图片] {alt ?? ''}
      </a>
    ),
  input: ({ type, checked }) =>
    type === 'checkbox' ? (
      <input type="checkbox" checked={checked === true} readOnly className="mr-1 align-middle" />
    ) : null,
};

/**
 * Message bodies are model-generated Markdown. Raw HTML is skipped, links are
 * restricted to http/https/mailto, and remote images never load.
 */
export const MessageBody = memo(function MessageBody({ message }: MessageBodyProps) {
  if (message.tombstone) {
    return <p className="text-[13px] text-muted-foreground italic">消息已撤回</p>;
  }

  const names = mentionNames(message);
  if (message.bodyFormat !== 'markdown') {
    return <PlainText text={message.body} names={names} />;
  }

  if (message.body.trim().length === 0) {
    return <p className="text-[13px] text-muted-foreground italic">（空消息）</p>;
  }

  return (
    <div className="max-w-full text-[13px] break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMentionHighlight(names)]}
        components={markdownComponents}
        skipHtml
        urlTransform={safeUrl}
      >
        {message.body}
      </ReactMarkdown>
    </div>
  );
});
