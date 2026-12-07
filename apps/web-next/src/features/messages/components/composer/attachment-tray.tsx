import { FileText, LoaderCircle, Paperclip, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils/cn';
import type { DraftAttachment } from '../../hooks/use-attachment-upload';
import { formatAttachmentBytes } from '../../lib/attachment';

interface AttachmentTrayProps {
  readonly attachments: readonly DraftAttachment[];
  readonly disabled: boolean;
  readonly onRemove: (id: string) => void;
  readonly onRetry: (id: string) => void;
}

export function AttachmentTray({ attachments, disabled, onRemove, onRetry }: AttachmentTrayProps) {
  if (attachments.length === 0) return null;

  return (
    <ul className="flex flex-wrap gap-1.5 px-3 pt-2" aria-label="待发送附件">
      {attachments.map((draft) => {
        const percent = Math.round(draft.progress * 100);
        return (
          <li
            key={draft.id}
            data-testid={`attachment-draft-${draft.file.name}`}
            data-state={draft.state}
            className={cn(
              'flex max-w-full min-w-52 flex-col gap-1 rounded-lg border px-2 py-1.5 text-[11px]',
              draft.state === 'error'
                ? 'border-destructive/40 bg-destructive/5'
                : 'border-border bg-background',
            )}
          >
            <div className="flex items-center gap-1.5">
              {draft.state === 'uploading' ? (
                <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
              ) : draft.state === 'error' ? (
                <FileText className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
              ) : (
                <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
              <span className="min-w-0 flex-1 truncate font-medium" title={draft.file.name}>
                {draft.file.name}
              </span>
              {draft.state === 'error' ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-1.5 text-[10px]"
                  onClick={() => {
                    onRetry(draft.id);
                  }}
                  disabled={disabled}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  重试
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-6 shrink-0"
                aria-label={`${draft.state === 'uploading' ? '取消上传' : '移除附件'} ${draft.file.name}`}
                onClick={() => {
                  onRemove(draft.id);
                }}
                disabled={disabled}
              >
                <X className="size-3" aria-hidden="true" />
              </Button>
            </div>

            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <span>{formatAttachmentBytes(draft.file.size)}</span>
              <span aria-live="polite">
                {draft.state === 'uploading'
                  ? `上传中 ${String(percent)}%`
                  : draft.state === 'ready'
                    ? `已上传 v${String(draft.uploaded?.versionSeq ?? 1)}`
                    : '上传失败'}
              </span>
            </div>

            {draft.state === 'uploading' ? (
              <span
                className="block h-1 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-label={`${draft.file.name} 上传进度`}
              >
                <span
                  className="block h-full rounded-full bg-primary transition-[width]"
                  style={{ width: `${String(percent)}%` }}
                />
              </span>
            ) : null}

            {draft.state === 'error' && draft.error !== null ? (
              <p className="text-[10px] text-destructive" role="alert">
                {draft.error}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
