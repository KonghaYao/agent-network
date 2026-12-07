import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { ChatMessage } from '../api/types';

interface RecallDialogProps {
  readonly message: ChatMessage | null;
  readonly pending: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}

export function RecallDialog({ message, pending, onConfirm, onClose }: RecallDialogProps) {
  if (message === null) return null;
  const preview = message.body.replace(/\s+/g, ' ').trim().slice(0, 160);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="size-4 text-destructive" aria-hidden="true" />
            撤回这条消息？
          </DialogTitle>
          <DialogDescription>
            撤回后正文会被清空，同时取消置顶和关联的派发请求。其他人看到“消息已撤回”，此操作无法撤销。
          </DialogDescription>
        </DialogHeader>

        <blockquote className="max-h-32 overflow-y-auto rounded-lg border bg-muted/30 px-3 py-2 text-xs leading-relaxed break-words whitespace-pre-wrap">
          {preview.length > 0 ? preview : '（无正文）'}
        </blockquote>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={onConfirm}
            disabled={pending}
            data-testid="recall-confirm"
          >
            {pending ? '撤回中…' : '确认撤回'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
