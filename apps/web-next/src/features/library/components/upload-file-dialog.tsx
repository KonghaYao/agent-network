import { useState } from 'react';
import { LoaderCircle, RotateCcw, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { FileWriteResult } from '@/lib/api/types';
import { useFileUpload } from '../hooks/use-file-upload';
import { formatBytes, LIBRARY_UPLOAD_MAX_BYTES } from '../lib/file-kind';

interface UploadFileDialogProps {
  readonly projectId: string;
  readonly directory: string;
  readonly initialFile: File | null;
  readonly onClose: () => void;
  readonly onUploaded: (result: FileWriteResult) => void;
}

export function UploadFileDialog({
  projectId,
  directory,
  initialFile,
  onClose,
  onUploaded,
}: UploadFileDialogProps) {
  const [selected, setSelected] = useState<File | null>(initialFile);
  const { state, start, retry, cancel, reset } = useFileUpload({
    projectId,
    directory,
    onUploaded,
  });

  const close = () => {
    reset();
    onClose();
  };

  const choose = (file: File | null) => {
    if (file === null) return;
    reset();
    setSelected(file);
  };

  const busy = state.status === 'preparing' || state.status === 'uploading';
  const progress = state.status === 'uploading' ? state.percent : 0;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>上传文件</DialogTitle>
          <DialogDescription>
            上传到 <code className="text-xs">{directory}</code>。单文件不超过{' '}
            {LIBRARY_UPLOAD_MAX_BYTES / (1024 * 1024)} MiB，上传过程可取消或重试。
          </DialogDescription>
        </DialogHeader>

        <div
          className="rounded-xl border border-dashed bg-muted/20 p-5 text-center"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            choose(event.dataTransfer.files.item(0));
          }}
        >
          <Upload className="mx-auto size-5 text-muted-foreground" aria-hidden="true" />
          <p className="mt-2 text-sm">把文件拖到这里，或选择文件</p>
          <Input
            aria-label="选择上传文件"
            type="file"
            className="mx-auto mt-3 max-w-sm text-xs"
            disabled={busy}
            onChange={(event) => choose(event.target.files?.item(0) ?? null)}
          />
        </div>

        {selected === null ? (
          <p className="text-xs text-muted-foreground">还没有选择文件。</p>
        ) : (
          <div className="rounded-lg border px-3 py-2 text-xs">
            <p className="truncate font-medium">{selected.name}</p>
            <p className="mt-0.5 text-muted-foreground">
              {formatBytes(selected.size)}
              {selected.size > LIBRARY_UPLOAD_MAX_BYTES ? ' · 超过 16 MiB 上限' : ''}
            </p>
          </div>
        )}

        {busy ? (
          <div className="flex flex-col gap-1.5" aria-live="polite">
            <div className="flex items-center justify-between text-xs">
              <span>{state.status === 'preparing' ? '准备上传…' : `上传中 ${progress}%`}</span>
              <span className="text-muted-foreground">请保持页面打开</span>
            </div>
            <div
              role="progressbar"
              aria-label="上传进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
              className="h-2 overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full bg-foreground transition-[width]"
                style={{
                  width: state.status === 'preparing' ? '8%' : `${String(Math.max(5, progress))}%`,
                }}
              />
            </div>
          </div>
        ) : null}

        {state.status === 'error' ? (
          <p className="text-xs text-destructive" role="alert">
            {state.message}
          </p>
        ) : null}
        {state.status === 'cancelled' ? (
          <p className="text-xs text-muted-foreground" role="status">
            上传已取消，可以重试。
          </p>
        ) : null}

        <DialogFooter>
          {busy ? (
            <Button type="button" variant="ghost" onClick={cancel}>
              <X aria-hidden="true" />
              取消上传
            </Button>
          ) : (
            <Button type="button" variant="ghost" onClick={close}>
              关闭
            </Button>
          )}
          {state.status === 'error' && state.retryable ? (
            <Button type="button" variant="outline" onClick={retry}>
              <RotateCcw aria-hidden="true" />
              重试
            </Button>
          ) : null}
          <Button
            type="button"
            disabled={selected === null || busy}
            onClick={() => {
              if (selected !== null) start(selected);
            }}
          >
            {busy ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <Upload aria-hidden="true" />
            )}
            {state.status === 'error' || state.status === 'cancelled' ? '重新上传' : '开始上传'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
