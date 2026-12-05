import { useEffect, useState } from 'react';
import { ApiError } from '../lib/api.ts';
import {
  copyRoomAttachmentToLibrary,
  readRoomAttachment,
  roomAttachmentContentUrl,
  type NetworkMessageAttachment,
} from '../lib/network-api.ts';
import { errorMessage, formatFullTime, formatBytes } from './format.ts';

type PreviewKind = 'image' | 'pdf' | 'text' | null;

interface MessageAttachmentsProps {
  readonly roomId: string;
  readonly projectId: string | null;
  readonly attachments: readonly NetworkMessageAttachment[];
  readonly disabled: boolean;
}

export function MessageAttachments({
  roomId,
  projectId,
  attachments,
  disabled,
}: MessageAttachmentsProps) {
  const [preview, setPreview] = useState<NetworkMessageAttachment | null>(null);
  if (attachments.length === 0) return null;
  return (
    <>
      <div className="message-attachments">
        {attachments.map((attachment) => (
          <AttachmentCard
            key={attachment.fileRefId}
            roomId={roomId}
            projectId={projectId}
            attachment={attachment}
            disabled={disabled}
            onPreview={() => setPreview(attachment)}
          />
        ))}
      </div>
      {preview === null ? null : (
        <AttachmentPreview
          roomId={roomId}
          attachment={preview}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}

function AttachmentCard({
  roomId,
  projectId,
  attachment,
  disabled,
  onPreview,
}: {
  readonly roomId: string;
  readonly projectId: string | null;
  readonly attachment: NetworkMessageAttachment;
  readonly disabled: boolean;
  readonly onPreview: () => void;
}) {
  const [copyState, setCopyState] = useState<
    | { readonly kind: 'idle' }
    | { readonly kind: 'busy' }
    | { readonly kind: 'done'; readonly path: string }
    | { readonly kind: 'error'; readonly message: string }
  >({ kind: 'idle' });
  const previewKind = previewKindOf(attachment);
  const downloadUrl = roomAttachmentContentUrl(
    roomId,
    attachment.fileRefId,
    true,
  );

  const copy = async () => {
    if (projectId === null || disabled) return;
    setCopyState({ kind: 'busy' });
    try {
      const result = await copyRoomAttachmentToLibrary(projectId, {
        roomId,
        fileRefId: attachment.fileRefId,
        requestId: crypto.randomUUID(),
      });
      setCopyState({ kind: 'done', path: result.entry.path });
    } catch (error) {
      setCopyState({ kind: 'error', message: errorMessage(error) });
    }
  };

  return (
    <div className="attachment-card" data-testid={`attachment-${attachment.fileRefId}`}>
      <div className="attachment-card-head">
        <span className="attachment-icon" aria-hidden="true">
          {iconFor(attachment)}
        </span>
        <div className="attachment-card-copy">
          <span className="attachment-name" title={attachment.name}>
            {attachment.name}
          </span>
          <span className="attachment-meta">
            {formatBytes(attachment.sizeBytes)} · {mimeLabel(attachment.mimeType, attachment.name)} ·{' '}
            {attachment.authorName ?? '未知作者'} · v{String(attachment.versionSeq)}
          </span>
          <span className="attachment-fixed">
            固定版本 {shortId(attachment.versionId)} · {' '}
            {formatFullTime(attachment.createdAt)}
          </span>
        </div>
      </div>
      <div className="attachment-actions">
        {previewKind === null ? (
          <span className="attachment-no-preview">二进制附件</span>
        ) : (
          <button type="button" className="ghost small" onClick={onPreview}>
            预览
          </button>
        )}
        <a className="ghost small button-link" href={downloadUrl} download={attachment.name}>
          下载
        </a>
        {projectId === null ? null : (
          <button
            type="button"
            className="ghost small"
            onClick={() => void copy()}
            disabled={disabled || copyState.kind === 'busy' || copyState.kind === 'done'}
          >
            {copyState.kind === 'busy'
              ? '正在固定…'
              : copyState.kind === 'done'
                ? '已保存到 Library'
                : '保存到项目 Library'}
          </button>
        )}
      </div>
      {copyState.kind === 'done' ? (
        <p className="attachment-copy-note" role="status">
          固定交付已在 Library 中的 {copyState.path}，源文件更新不影响该版本。
        </p>
      ) : null}
      {copyState.kind === 'error' ? (
        <p className="attachment-copy-note is-error" role="alert">
          {copyState.message}
        </p>
      ) : null}
    </div>
  );
}

function AttachmentPreview({
  roomId,
  attachment,
  onClose,
}: {
  readonly roomId: string;
  readonly attachment: NetworkMessageAttachment;
  readonly onClose: () => void;
}) {
  const kind = previewKindOf(attachment) ?? 'binary';
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (kind !== 'text') return;
    let cancelled = false;
    setText(null);
    setError(null);
    void readRoomAttachment(roomId, attachment.fileRefId)
      .then((result) => {
        if (cancelled) return;
        if (result.contentText === null) {
          setError('该文本附件超过 256 KiB，请下载后查看。');
        } else {
          setText(result.contentText);
        }
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setError(
          failure instanceof ApiError && failure.status === 404
            ? '附件不存在，或你已不在该会话中。'
            : errorMessage(failure),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [attachment.fileRefId, kind, roomId]);

  const inlineUrl = roomAttachmentContentUrl(roomId, attachment.fileRefId);
  return (
    <div className="attachment-preview-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className={`attachment-preview is-${kind}`}
        role="dialog"
        aria-modal="true"
        aria-label={`预览 ${attachment.name}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="attachment-preview-head">
          <div>
            <strong>{attachment.name}</strong>
            <span>
              {formatBytes(attachment.sizeBytes)} · v{String(attachment.versionSeq)} · 固定版本
            </span>
          </div>
          <div className="attachment-preview-actions">
            <a
              className="ghost small button-link"
              href={roomAttachmentContentUrl(roomId, attachment.fileRefId, true)}
              download={attachment.name}
            >
              下载
            </a>
            <button type="button" className="icon-button" onClick={onClose} aria-label="关闭预览">
              ×
            </button>
          </div>
        </header>
        <div className="attachment-preview-body">
          {kind === 'image' ? (
            <img src={inlineUrl} alt={attachment.name} />
          ) : kind === 'pdf' ? (
            <object
              data={inlineUrl}
              type="application/pdf"
              aria-label={attachment.name}
            >
              <p className="muted">
                当前浏览器无法内嵌 PDF，请{' '}
                <a href={roomAttachmentContentUrl(roomId, attachment.fileRefId, true)}>
                  下载 PDF
                </a>
                。
              </p>
            </object>
          ) : kind === 'text' ? (
            error === null ? (
              text === null ? (
                <p className="muted">正在读取文本…</p>
              ) : (
                <pre>{text}</pre>
              )
            ) : (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )
          ) : (
            <p className="muted">该类型只提供下载。</p>
          )}
        </div>
      </section>
    </div>
  );
}

function previewKindOf(attachment: NetworkMessageAttachment): PreviewKind {
  const mime = attachment.mimeType.toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (
    mime.startsWith('text/') ||
    [
      'application/json',
      'application/xml',
      'application/yaml',
      'application/x-yaml',
      'application/javascript',
      'application/typescript',
      'application/sql',
    ].includes(mime) ||
    /\.(md|markdown|txt|json|ya?ml|csv|ts|tsx|js|jsx|go|rs|py|sql|html|css|sh|toml|ini|log)$/i.test(
      attachment.name,
    )
  ) {
    return 'text';
  }
  return null;
}

function mimeLabel(mimeType: string, name: string): string {
  const mime = mimeType.toLowerCase();
  if (mime.startsWith('image/')) return '图片';
  if (mime === 'application/pdf') return 'PDF';
  if (mime.startsWith('text/')) return '文本';
  if (mime === 'application/json') return 'JSON';
  if (mime === '') return name.split('.').at(-1)?.toUpperCase() ?? '文件';
  return mime.split('/').at(-1)?.toUpperCase() ?? '文件';
}

function iconFor(attachment: NetworkMessageAttachment): string {
  const kind = previewKindOf(attachment);
  if (kind === 'image') return '🖼';
  if (kind === 'pdf') return '▤';
  if (kind === 'text') return '📄';
  return '📦';
}

function shortId(value: string): string {
  return value.length <= 8 ? value : value.slice(0, 8);
}
