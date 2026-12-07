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
import { getRoomTitle, leaveRoom } from '@/features/messages/api';
import { describeActionError } from '@/features/shell/lib/errors';
import type { NetworkRoomSummary } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

interface LeaveRoomDialogProps {
  readonly room: NetworkRoomSummary | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onLeft: (roomId: string) => void;
}

export function LeaveRoomDialog({ room, onOpenChange, onLeft }: LeaveRoomDialogProps) {
  const queryClient = useQueryClient();
  const leaveMutation = useMutation({
    mutationFn: leaveRoom,
    onSuccess: async (result, roomId) => {
      onOpenChange(false);
      await queryClient.invalidateQueries({ queryKey: queryKeys.rooms.all });
      toast.success(`已离开「${room === null ? '会话' : getRoomTitle(room)}」`);
      onLeft(result.roomId ?? roomId);
    },
    onError: (error) => {
      toast.error(describeActionError(error, '离开会话失败，请重试。'));
    },
  });

  const isPending = leaveMutation.isPending;

  return (
    <Dialog
      open={room !== null}
      onOpenChange={(next) => {
        if (!next && isPending) return;
        if (!next) onOpenChange(false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>离开会话</DialogTitle>
          <DialogDescription>
            {room === null
              ? '离开后将从会话列表中移除。'
              : `离开「${getRoomTitle(room)}」后，该会话会从你的列表中移除；之后仍可被重新邀请。`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            onClick={() => {
              onOpenChange(false);
            }}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={isPending || room === null}
            onClick={() => {
              if (room === null) return;
              leaveMutation.mutate(room.id);
            }}
          >
            {isPending ? (
              <>
                <LoaderCircle className="animate-spin" aria-hidden="true" />
                正在离开…
              </>
            ) : (
              '离开会话'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
