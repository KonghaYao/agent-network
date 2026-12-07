import { LoaderCircle, UserMinus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { roleLabel } from '@/features/members/lib/member-rules';
import type { ProjectMemberView } from '@/lib/api/types';

interface RemoveMemberDialogProps {
  readonly member: ProjectMemberView | null;
  readonly pending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: (member: ProjectMemberView) => void;
}

export function RemoveMemberDialog({
  member,
  pending,
  onOpenChange,
  onConfirm,
}: RemoveMemberDialogProps) {
  return (
    <Dialog
      open={member !== null}
      onOpenChange={(open) => {
        if (!open && !pending) onOpenChange(false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserMinus className="size-4" aria-hidden="true" />
            移除成员
          </DialogTitle>
          <DialogDescription>
            {member === null
              ? ''
              : `确定将「${member.displayName}」（${roleLabel(member.role)}）移出项目吗？`}
          </DialogDescription>
        </DialogHeader>

        <ul className="flex flex-col gap-1.5 rounded-md border bg-muted/30 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          <li>· 会撤销该成员在所有关联项目群的成员资格</li>
          <li>· 会取消其作为负责人的任务派发</li>
          <li>· 会重新计算资料库访问授权</li>
          <li>· 此操作不可撤销，需要重新邀请才能加入</li>
        </ul>

        <DialogFooter>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => {
              onOpenChange(false);
            }}
          >
            取消
          </Button>
          <Button
            variant="destructive"
            disabled={pending || member === null}
            onClick={() => {
              if (member !== null) onConfirm(member);
            }}
          >
            {pending ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <UserMinus aria-hidden="true" />
            )}
            确认移除
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
