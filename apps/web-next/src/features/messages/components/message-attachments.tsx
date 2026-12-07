import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Download, FileText, ImageOff, LoaderCircle } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ApiError } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { cn } from '@/lib/utils/cn';
import { readRoomAttachment, roomAttachmentContentUrl } from '../api/attachments';
import type { MessageAttachment } from '../api/types';
import { attachmentPreviewKind, formatAttachmentBytes } from '../lib/attachment';

interface MessageAttachmentsProps {
  readonly roomId: string;
  readonly attachments: readonly MessageAttachment[];
}

function mimeLabel(attachment: MessageAttachment): string {
  if (attachment.mimeType.startsWith('image/')) return '图片';
  if (attachment.mimeType === 'application/pdf') return 'PDF';
  if (attachmentPreviewKind(attachment) === 'text') return '文本';
  return '文件';
}

function describePreviewError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return '没有权限查看该附件。';
    if (error.status === 404) return '附件不存在或已被移除。';
    if (error.status === 0) return '网络连接失败，无法加载附件。';
  }
  return '附件加载失败，请稍后重试。';
}

function ImageAttachment({
  roomId,
  attachment,
  onOpen,
}: {
  readonly roomId: string;
  readonly attachment: MessageAttachment;
  readonly onOpen: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const source = roomAttachmentContentUrl(roomId, attachment.fileRefId);

  if (failed) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-background/80 px-2 py-1.5 text-[11px] text-destructive">
        <ImageOff className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">图片加载失败 · {attachment.name}</span>
        <a
          className="shrink-0 underline underline-offset-2"
          href={roomAttachmentContentUrl(roomId, attachment.fileRefId, true)}
          download={attachment.name}
        >
          下载
        </a>
      </div>
    );
  }

  return (
    <button
      type="button"
      className="group/image block max-w-full overflow-hidden rounded-lg border border-black/10 bg-background/80"
      onClick={onOpen}
      aria-label={`预览图片 ${attachment.name}`}
    >
      <img
        src={source}
        alt={attachment.name}
        loading="lazy"
        className="max-h-64 max-w-full object-contain"
        onError={() => {
          setFailed(true);
        }}
      />
      <span className="flex items-center justify-between gap-2 px-2 py-1 text-[10px] text-muted-foreground">
        <span className="truncate">{attachment.name}</span>
        <span className="shrink-0">{formatAttachmentBytes(attachment.sizeBytes)}</span>
      </span>
    </button>
  );
}

function AttachmentPreviewDialog({
  roomId,
  attachment,
  onClose,
}: {
  readonly roomId: string;
  readonly attachment: MessageAttachment | null;
  readonly onClose: () => void;
}) {
  const kind = attachment === null ? 'none' : attachmentPreviewKind(attachment);
  const text = useQuery({
    queryKey:
      attachment === null
        ? queryKeys.messages.attachment(roomId, 'none')
        : queryKeys.messages.attachment(roomId, attachment.fileRefId),
    queryFn: () => readRoomAttachment(roomId, attachment === null ? '' : attachment.fileRefId),
    enabled: attachment !== null && kind === 'text',
    retry: false,
    staleTime: 60_000,
  });

  if (attachment === null) return null;
  const downloadUrl = roomAttachmentContentUrl(roomId, attachment.fileRefId, true);
  const inlineUrl = roomAttachmentContentUrl(roomId, attachment.fileRefId);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-hidden">
        <DialogHeader>
          <DialogTitle className="truncate pr-6">{attachment.name}</DialogTitle>
          <DialogDescription>
            {mimeLabel(attachment)} · {formatAttachmentBytes(attachment.sizeBytes)}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 overflow-auto rounded-lg border bg-muted/20 p-3">
          {kind === 'image' ? (
            <img
              src={inlineUrl}
              alt={attachment.name}
              className="mx-auto max-h-[60vh] max-w-full object-contain"
            />
          ) : kind === 'text' ? (
            text.isPending ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                正在加载文本预览…
              </p>
            ) : text.isError ? (
              <p className="flex items-start gap-2 text-xs text-destructive" role="alert">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                {describePreviewError(text.error)}
              </p>
            ) : text.data.contentText === null || text.data.contentText.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {text.data.previewable ? '文件内容为空。' : '服务端不支持该文件的在线预览。'}
              </p>
            ) : (
              <pre className="max-h-[55vh] overflow-auto text-[12px] leading-relaxed break-words whitespace-pre-wrap">
                {text.data.contentText}
              </pre>
            )
          ) : (
            <p className="text-xs text-muted-foreground">
              该文件类型不支持在线预览，请下载后查看。
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2">
          <a
            className="inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-medium hover:bg-muted"
            href={downloadUrl}
            download={attachment.name}
          >
            <Download className="size-3.5" aria-hidden="true" />
            下载
          </a>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Attachment cards live inside the message bubble; recalled messages hide them. */
export function MessageAttachments({ roomId, attachments }: MessageAttachmentsProps) {
  const [preview, setPreview] = useState<MessageAttachment | null>(null);
  if (attachments.length === 0) return null;

  return (
    <>
      <div className="mt-1.5 flex flex-col gap-1.5" data-testid="message-attachments">
        {attachments.map((attachment) => {
          const kind = attachmentPreviewKind(attachment);
          if (kind === 'image') {
            return (
              <div
                key={attachment.fileRefId}
                data-testid={`message-attachment-${attachment.fileRefId}`}
              >
                <ImageAttachment
                  roomId={roomId}
                  attachment={attachment}
                  onOpen={() => {
                    setPreview(attachment);
                  }}
                />
              </div>
            );
          }

          const downloadUrl = roomAttachmentContentUrl(roomId, attachment.fileRefId, true);
          return (
            <div
              key={attachment.fileRefId}
              data-testid={`message-attachment-${attachment.fileRefId}`}
              className="flex max-w-full items-center gap-2 rounded-lg border border-black/10 bg-background/80 px-2 py-1.5 text-[11px] text-foreground"
            >
              <FileText className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium" title={attachment.name}>
                  {attachment.name}
                </p>
                <p className="text-[10px] text-muted-foreground">
                  {formatAttachmentBytes(attachment.sizeBytes)} · {mimeLabel(attachment)}
                </p>
              </div>
              {kind === 'text' ? (
                <button
                  type="button"
                  className={cn(
                    'shrink-0 rounded px-1.5 py-0.5 underline underline-offset-2',
                    'hover:bg-muted',
                  )}
                  onClick={() => {
                    setPreview(attachment);
                  }}
                >
                  预览
                </button>
              ) : null}
              <a
                className="shrink-0 rounded px-1.5 py-0.5 underline underline-offset-2 hover:bg-muted"
                href={downloadUrl}
                download={attachment.name}
              >
                下载
              </a>
            </div>
          );
        })}
      </div>

      <AttachmentPreviewDialog
        roomId={roomId}
        attachment={preview}
        onClose={() => {
          setPreview(null);
        }}
      />
    </>
  );
}
