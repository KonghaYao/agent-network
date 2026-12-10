import { useMemo } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useEligibleAgents } from '../hooks/use-meetings';
import { useMeetingMutations } from '../hooks/use-meeting-mutations';
import type { MeetingDetailView } from '../api/types';

export function MeetingParticipantsDialog({
  meeting,
  open,
  onOpenChange,
  onUpdated,
}: {
  meeting: MeetingDetailView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated?: (meeting: MeetingDetailView) => void;
}) {
  const eligible = useEligibleAgents(meeting.parentRoomId);
  const mutations = useMeetingMutations();
  const current = useMemo(
    () =>
      new Set(
        meeting.participants
          .filter((person) => person.leftAt === null)
          .map((person) => person.userId),
      ),
    [meeting.participants],
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>管理参与者</DialogTitle>
        </DialogHeader>
        <div className="max-h-72 space-y-2 overflow-y-auto">
          {meeting.participants
            .filter((person) => person.leftAt === null)
            .map((person) => (
              <div key={person.userId} className="flex items-center justify-between text-sm">
                <span>{person.displayName}</span>
                {person.userId === meeting.createdByUserId ? (
                  <span className="text-xs text-muted-foreground">创建者</span>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={mutations.remove.isPending}
                    onClick={() =>
                      void mutations.remove
                        .mutateAsync({ meetingId: meeting.id, userId: person.userId })
                        .then(onUpdated)
                        .catch(() => undefined)
                    }
                  >
                    移除
                  </Button>
                )}
              </div>
            ))}
          <div className="my-3 border-t" />
          {eligible.isPending ? (
            <p>加载 Agent…</p>
          ) : eligible.isError ? (
            <p className="text-sm text-destructive">{eligible.error.message}</p>
          ) : (
            eligible.data
              ?.filter((agent) => !current.has(agent.userId))
              .map((agent) => (
                <div key={agent.userId} className="flex items-center justify-between text-sm">
                  <span>{agent.displayName}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={mutations.add.isPending}
                    onClick={() =>
                      void mutations.add
                        .mutateAsync({ meetingId: meeting.id, userId: agent.userId })
                        .then(onUpdated)
                        .catch(() => undefined)
                    }
                  >
                    加入
                  </Button>
                </div>
              ))
          )}
          {eligible.data?.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Coordinator 只负责会议纪要，不参与会议。
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
