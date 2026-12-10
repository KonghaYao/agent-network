import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { MeetingDetailView } from '../api/types';
import { useMeetingMutations } from '../hooks/use-meeting-mutations';

export function EndMeetingDialog({
  meeting,
  open,
  onOpenChange,
  onEnded,
}: {
  meeting: Pick<MeetingDetailView, 'id' | 'title'>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEnded?: (meeting: MeetingDetailView) => void;
}) {
  const mutation = useMeetingMutations().end;
  async function confirm() {
    try {
      const updated = await mutation.mutateAsync(meeting.id);
      onEnded?.(updated);
      onOpenChange(false);
    } catch {
      // The BFF error stays visible in this dialog for an explicit retry.
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>结束会议？</DialogTitle>
          <DialogDescription>
            “{meeting.title}”将归档，参与者不能再发言，并开始生成纪要。
          </DialogDescription>
        </DialogHeader>
        {mutation.error ? (
          <p role="alert" className="text-sm text-destructive">
            {mutation.error.message}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            继续会议
          </Button>
          <Button
            variant="destructive"
            disabled={mutation.isPending}
            onClick={() => void confirm()}
          >
            {mutation.isPending ? '结束中…' : '结束会议'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
