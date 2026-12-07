import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

function safeHttpUrl(url: string | undefined): string | undefined {
  if (url === undefined || url.trim() === '') return undefined;
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

const components: Components = {
  a({ href, children }) {
    const safe = safeHttpUrl(href);
    if (safe === undefined) {
      return <span className="underline decoration-dotted underline-offset-2">{children}</span>;
    }
    return (
      <a
        href={safe}
        target="_blank"
        rel="noreferrer noopener"
        className="text-foreground underline decoration-muted-foreground/60 underline-offset-2 hover:decoration-foreground"
      >
        {children}
      </a>
    );
  },
  img({ alt }) {
    return (
      <span className="my-2 inline-flex rounded-md border border-dashed bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
        图片未自动加载{alt === undefined || alt === '' ? '' : `：${alt}`}
      </span>
    );
  },
  h1({ children }) {
    return (
      <h1 className="mt-6 mb-3 text-xl font-semibold tracking-tight first:mt-0">{children}</h1>
    );
  },
  h2({ children }) {
    return (
      <h2 className="mt-5 mb-2 text-lg font-semibold tracking-tight first:mt-0">{children}</h2>
    );
  },
  h3({ children }) {
    return <h3 className="mt-4 mb-2 text-base font-semibold first:mt-0">{children}</h3>;
  },
  p({ children }) {
    return <p className="my-3 leading-7 first:mt-0 last:mb-0">{children}</p>;
  },
  ul({ children }) {
    return <ul className="my-3 list-disc space-y-1 pl-5">{children}</ul>;
  },
  ol({ children }) {
    return <ol className="my-3 list-decimal space-y-1 pl-5">{children}</ol>;
  },
  blockquote({ children }) {
    return (
      <blockquote className="my-3 border-l-2 border-border pl-4 text-muted-foreground">
        {children}
      </blockquote>
    );
  },
  hr() {
    return <hr className="my-5 border-border" />;
  },
  pre({ children }) {
    return (
      <pre className="my-3 overflow-x-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-6">
        {children}
      </pre>
    );
  },
  code({ children, className }) {
    return (
      <code
        className={
          className === undefined
            ? 'rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]'
            : 'font-mono text-[0.9em]'
        }
      >
        {children}
      </code>
    );
  },
  table({ children }) {
    return (
      <div className="my-4 overflow-x-auto rounded-lg border">
        <table className="w-full border-collapse text-left text-xs">{children}</table>
      </div>
    );
  },
  th({ children }) {
    return <th className="border-b bg-muted/50 px-3 py-2 font-medium">{children}</th>;
  },
  td({ children }) {
    return <td className="border-b px-3 py-2 align-top last:border-b-0">{children}</td>;
  },
};

export function MarkdownPreview({ source }: { readonly source: string }) {
  if (source.trim() === '') {
    return <p className="text-sm text-muted-foreground">这个文件还没有内容。</p>;
  }
  return (
    <div className="max-w-none text-sm text-foreground">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        urlTransform={(url) => safeHttpUrl(url) ?? ''}
        components={components}
      >
        {source}
      </Markdown>
    </div>
  );
}
