import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { toast } from 'sonner';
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
import { queryKeys } from '@/lib/query/keys';
import { blockUser, removeContact } from '../api/requests';
import { describeContactError } from '../lib/contact-errors';

export interface ContactActionTarget {
  readonly userId: string;
  readonly displayName: string;
}

interface BlockUserDialogProps {
  readonly target: ContactActionTarget | null;
  readonly onOpenChange: (open: boolean) => void;
}

const REASON_MAX = 1000;

export function BlockUserDialog({ target, onOpenChange }: BlockUserDialogProps) {
  if (target === null) return null;
  return <BlockUserDialogContent key={target.userId} target={target} onOpenChange={onOpenChange} />;
}

function BlockUserDialogContent({
  target,
  onOpenChange,
}: {
  readonly target: ContactActionTarget;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const block = useMutation({
    mutationFn: () => blockUser(target.userId, reason.trim().length === 0 ? null : reason.trim()),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.contacts.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.contactAnnotations.all }),
      ]);
      toast.success(`已拉黑「${target.displayName}」`);
      onOpenChange(false);
    },
    onError: (caught) => {
      const text = describeContactError(caught, '拉黑失败，请重试。');
      setError(text);
      toast.error(text);
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && block.isPending) return;
        if (!open) onOpenChange(false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>拉黑联系人</DialogTitle>
          <DialogDescription>
            拉黑「{target.displayName}」会解除联系人关系、取消双方待处理请求，并阻止新的联系人请求。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="contact-block-reason">原因（可选，仅自己可见）</Label>
          <Textarea
            id="contact-block-reason"
            rows={2}
            value={reason}
            maxLength={REASON_MAX}
            placeholder="记录拉黑原因，方便以后回顾"
            onChange={(event) => {
              setReason(event.target.value);
            }}
          />
        </div>
        {error === null ? null : (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => {
              onOpenChange(false);
            }}
            disabled={block.isPending}
          >
            取消
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              block.mutate();
            }}
            disabled={block.isPending}
          >
            {block.isPending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}
            拉黑
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface RemoveContactDialogProps {
  readonly target: ContactActionTarget | null;
  readonly onOpenChange: (open: boolean) => void;
}

export function RemoveContactDialog({ target, onOpenChange }: RemoveContactDialogProps) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (userId: string) => removeContact(userId),
    onSuccess: async (_removed, _userId) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.contacts.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.contactAnnotations.all }),
      ]);
      toast.success(`已移除联系人「${target?.displayName ?? ''}」`);
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error(describeContactError(error, '移除联系人失败，请重试。'));
    },
  });

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && remove.isPending) return;
        onOpenChange(open);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>移除联系人</DialogTitle>
          <DialogDescription>
            移除「{target?.displayName ?? ''}
            」后，对方会从联系人列表消失；已有会话和消息不受影响。之后可以重新发送联系人请求。
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => {
              onOpenChange(false);
            }}
            disabled={remove.isPending}
          >
            取消
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              if (target !== null) remove.mutate(target.userId);
            }}
            disabled={remove.isPending || target === null}
          >
            {remove.isPending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}
            移除联系人
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
