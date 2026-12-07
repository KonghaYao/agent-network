import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

interface StatusReasonDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly label: string;
  readonly placeholder: string;
  readonly confirmLabel: string;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: (reason: string) => void;
}

export function StatusReasonDialog({
  open,
  title,
  description,
  label,
  placeholder,
  confirmLabel,
  busy = false,
  error = null,
  onOpenChange,
  onConfirm,
}: StatusReasonDialogProps) {
  const [reason, setReason] = useState('');

  const submit = () => {
    const trimmed = reason.trim();
    if (trimmed.length === 0) return;
    onConfirm(trimmed);
  };

  const changeOpen = (next: boolean) => {
    if (!next) setReason('');
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : changeOpen(next))}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="status-reason">{label}</Label>
          <Textarea
            id="status-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={placeholder}
            rows={3}
            maxLength={2000}
          />
          {error === null ? null : (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
            type="button"
          >
            取消
          </Button>
          <Button onClick={submit} disabled={busy || reason.trim().length === 0} type="button">
            {busy ? '正在提交…' : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
