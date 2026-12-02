import { useCallback, useEffect, useRef, useState } from 'react';

import { LIMITS } from '../../../contracts/limits';
import { Button } from '../../app/lenso-controls';
import {
  ArchivePreviewError,
  archiveEntryDownloadName,
  archiveEntryKind,
  archiveEntryMime,
  archiveEntryTypeLabel,
  archiveSizeError,
  extractArchiveEntry,
  loadArchive,
  type ArchiveEntry,
  type ArchiveEntryPreviewKind,
  type ArchiveListing,
  type ArchiveSource,
} from '../../lib/archive-preview';
import { formatFileSize, textPreviewLimit, type RoomFileItem } from '../../lib/files-ui';
import { MarkdownIsland } from '../chat/MarkdownIsland';

const PDF_REVOKE_DELAY_MS = 60_000;
const DOWNLOAD_REVOKE_DELAY_MS = 30_000;

type ArchiveState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; listing: ArchiveListing };

type EntryState =
  | { status: 'idle' }
  | { status: 'loading'; entry: ArchiveEntry }
  | { status: 'error'; entry: ArchiveEntry; message: string }
  | {
      status: 'ready';
      entry: ArchiveEntry;
      kind: ArchiveEntryPreviewKind;
      text?: string;
      truncated: boolean;
      url: string;
    };

function failureMessage(error: unknown): string {
  if (error instanceof ArchivePreviewError) return error.message;
  if (error instanceof Error && /^HTTP \d{3}$/u.test(error.message)) {
    return `读取压缩包失败：${error.message}，请下载后查看。`;
  }
  return '读取压缩包失败，请下载后查看。';
}

function createObjectUrl(data: Uint8Array, mime: string): string {
  return URL.createObjectURL(new Blob([data as BlobPart], { type: mime || 'application/octet-stream' }));
}

/**
 * 压缩包预览：先列出条目，选中后再解压单条。
 *
 * 所有条目名、文本与下载文件名都通过 React 文本节点/属性写入；HTML 只按
 * 原文放进 `<pre>`，不会创建 iframe 或执行脚本。图片/音视频/PDF 使用短时
 * Blob URL，PDF 只提供用户点击的新标签入口，不在页面内嵌渲染。
 */
export function ArchivePreview({ item, previewUrl }: { item: RoomFileItem; previewUrl: string | null }) {
  const [archive, setArchive] = useState<ArchiveState>({ status: 'loading' });
  const [entryState, setEntryState] = useState<EntryState>({ status: 'idle' });
  const sourceRef = useRef<ArchiveSource | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const deferredUrlsRef = useRef<Set<string>>(new Set());

  const revokeObjectUrls = useCallback((keepDeferred: boolean) => {
    const urls = objectUrlsRef.current;
    objectUrlsRef.current = [];
    for (const url of urls) {
      if (keepDeferred && deferredUrlsRef.current.has(url)) continue;
      URL.revokeObjectURL(url);
    }
    if (!keepDeferred) deferredUrlsRef.current.clear();
  }, []);

  const trackObjectUrl = useCallback((data: Uint8Array, mime: string): string => {
    const url = createObjectUrl(data, mime);
    objectUrlsRef.current.push(url);
    return url;
  }, []);

  const deferRevoke = useCallback((url: string) => {
    deferredUrlsRef.current.add(url);
    window.setTimeout(() => {
      deferredUrlsRef.current.delete(url);
      URL.revokeObjectURL(url);
    }, PDF_REVOKE_DELAY_MS);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    sourceRef.current = null;
    revokeObjectUrls(true);
    setEntryState({ status: 'idle' });
    setArchive({ status: 'loading' });

    void (async () => {
      try {
        const sizeError = archiveSizeError(item.size);
        if (sizeError) throw new ArchivePreviewError(sizeError, 'size');
        if (!previewUrl) throw new ArchivePreviewError('预览链接无效，请下载后查看。', 'format');
        const response = await fetch(previewUrl, {
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const lengthError = archiveSizeError(Number(response.headers.get('content-length')));
        if (lengthError) throw new ArchivePreviewError(lengthError, 'size');
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (cancelled || controller.signal.aborted) return;
        const readError = archiveSizeError(bytes.byteLength);
        if (readError) throw new ArchivePreviewError(readError, 'size');
        const loaded = await loadArchive(bytes, item);
        if (cancelled || controller.signal.aborted) return;
        sourceRef.current = loaded.source;
        setArchive({ status: 'ready', listing: loaded.listing });
      } catch (error) {
        if (cancelled || controller.signal.aborted) return;
        setArchive({ status: 'error', message: failureMessage(error) });
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      sourceRef.current = null;
      revokeObjectUrls(true);
    };
  }, [item, previewUrl, revokeObjectUrls]);

  const selectEntry = (entry: ArchiveEntry) => {
    const source = sourceRef.current;
    if (!source) {
      setEntryState({ status: 'error', entry, message: '压缩包尚未读取完成，请稍后重试。' });
      return;
    }
    setEntryState({ status: 'loading', entry });
    revokeObjectUrls(true);
    try {
      const bytes = extractArchiveEntry(source, entry);
      const kind = archiveEntryKind(entry);
      const url = trackObjectUrl(bytes, archiveEntryMime(entry));
      let text: string | undefined;
      let truncated = false;
      if (kind === 'text' || kind === 'html' || kind === 'markdown') {
        const limit = textPreviewLimit();
        truncated = bytes.byteLength > limit;
        text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, limit));
      }
      setEntryState({ status: 'ready', entry, kind, text, truncated, url });
    } catch (error) {
      setEntryState({ status: 'error', entry, message: failureMessage(error) });
    }
  };

  const downloadEntry = (entry: ArchiveEntry) => {
    const source = sourceRef.current;
    if (!source) return;
    try {
      const bytes = extractArchiveEntry(source, entry);
      const url = URL.createObjectURL(
        new Blob([bytes as BlobPart], { type: archiveEntryMime(entry) || 'application/octet-stream' }),
      );
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = archiveEntryDownloadName(entry);
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_REVOKE_DELAY_MS);
    } catch (error) {
      setEntryState({ status: 'error', entry, message: failureMessage(error) });
    }
  };

  const backToList = () => {
    revokeObjectUrls(true);
    setEntryState({ status: 'idle' });
  };

  if (archive.status === 'loading') {
    return (
      <div className="archive-preview">
        <p className="file-preview-note">正在读取压缩包…</p>
      </div>
    );
  }

  if (archive.status === 'error') {
    return (
      <div className="archive-preview">
        <p className="file-preview-note" role="alert">{archive.message}</p>
        <p className="file-preview-note">压缩包内容未在服务器解压；可下载后使用本地工具查看。</p>
      </div>
    );
  }

  if (entryState.status === 'idle') {
    const { listing } = archive;
    return (
      <div className="archive-preview">
        <p className="archive-summary">
          {listing.truncated
            ? `仅显示前 ${listing.entries.length} 个文件`
            : `共 ${listing.entries.length} 个文件`}
        </p>
        {listing.entries.length === 0 ? (
          <p className="file-preview-note">压缩包内没有可预览的文件。</p>
        ) : (
          <ul id="archive-entry-list" className="archive-entry-list" aria-label="压缩包条目">
            {listing.entries.map((entry, index) => (
              <li className="archive-entry" key={`${entry.name}-${index}`} data-archive-entry={entry.name}>
                <button className="archive-entry-open" type="button" onClick={() => selectEntry(entry)}>
                  <span className="archive-entry-name">{entry.name}</span>
                  <span className="archive-entry-size">{formatFileSize(entry.size)}</span>
                </button>
                <button className="archive-entry-download" type="button" onClick={() => downloadEntry(entry)}>
                  下载
                </button>
              </li>
            ))}
          </ul>
        )}
        {listing.truncated ? (
          <p className="archive-note">
            条目超过 {LIMITS.fileArchiveEntriesMax} 条，仅展示前 {LIMITS.fileArchiveEntriesMax} 条；请下载后查看全部。
          </p>
        ) : null}
      </div>
    );
  }

  const { entry } = entryState;
  return (
    <div className="archive-entry-view">
      <div className="archive-entry-head">
        <Button id="archive-entry-back" type="button" onClick={backToList}>返回列表</Button>
        <div className="archive-entry-title">
          <h3>{entry.name}</h3>
          <p className="archive-entry-meta">
            {archiveEntryTypeLabel(entry)} · {formatFileSize(entry.size)}
          </p>
        </div>
        {entryState.status === 'ready' ? (
          <a
            id="archive-entry-download"
            className="archive-entry-download-link"
            href={entryState.url}
            download={archiveEntryDownloadName(entry)}
          >
            下载条目
          </a>
        ) : null}
      </div>

      {entryState.status === 'loading' ? (
        <p className="file-preview-note">正在解压条目…</p>
      ) : entryState.status === 'error' ? (
        <p className="file-preview-note" role="alert">{entryState.message}</p>
      ) : (
        <ArchiveEntryContent
          state={entryState}
          onOpenPdf={() => deferRevoke(entryState.url)}
        />
      )}
    </div>
  );
}

function ArchiveEntryContent({
  state,
  onOpenPdf,
}: {
  state: Extract<EntryState, { status: 'ready' }>;
  onOpenPdf: () => void;
}) {
  const { kind, text, truncated, url, entry } = state;
  const truncationNote = truncated
    ? (
        <p className="archive-note">
          文件较大，仅显示前 {Math.floor(textPreviewLimit() / 1024)} KB；可下载查看完整内容。
        </p>
      )
    : null;

  if (kind === 'image') {
    return <img className="archive-entry-image" src={url} alt={entry.name} referrerPolicy="no-referrer" />;
  }
  if (kind === 'pdf') {
    return (
      <div className="archive-entry-pdf">
        <p className="file-preview-note">PDF 使用浏览器原生阅读器打开。</p>
        <a
          id="archive-open-pdf"
          className="archive-entry-open-pdf"
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onOpenPdf}
        >
          在新标签打开 PDF
        </a>
      </div>
    );
  }
  if (kind === 'audio') {
    return <audio controls preload="metadata" src={url} />;
  }
  if (kind === 'video') {
    return <video controls preload="metadata" playsInline src={url} />;
  }
  if (kind === 'markdown') {
    return (
      <>
        {truncationNote}
        <div className="archive-entry-markdown">
          <MarkdownIsland text={text ?? ''} mentions={[]} preview={false} />
        </div>
      </>
    );
  }
  if (kind === 'html') {
    return (
      <>
        {truncationNote}
        <p className="archive-note">HTML 仅显示原文，不在页面内执行。</p>
        <pre className="archive-entry-text">{text ?? ''}</pre>
      </>
    );
  }
  if (kind === 'text') {
    return (
      <>
        {truncationNote}
        <pre className="archive-entry-text">{text ?? ''}</pre>
      </>
    );
  }
  return <p className="archive-note">该条目不支持在线预览，请下载条目后查看。</p>;
}
