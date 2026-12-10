import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useMeetingMutations } from '../hooks/use-meeting-mutations';
import type { MeetingDetailView } from '../api/types';
import { EndMeetingDialog } from './end-meeting-dialog';
import { MeetingParticipantsDialog } from './meeting-participants-dialog';

export function MeetingHeaderActions({
  meeting,
  onUpdated,
}: {
  meeting: MeetingDetailView;
  onUpdated?: (meeting: MeetingDetailView) => void;
}) {
  const [endOpen, setEndOpen] = useState(false);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const mutations = useMeetingMutations();

  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      {meeting.capabilities.canEnd ? (
        <Button size="sm" variant="outline" onClick={() => setEndOpen(true)}>
          结束会议
        </Button>
      ) : null}
      {meeting.capabilities.canManageParticipants ? (
        <Button size="sm" variant="outline" onClick={() => setPeopleOpen(true)}>
          管理参与者
        </Button>
      ) : null}
      {meeting.capabilities.canRetrySummary ? (
        <Button
          size="sm"
          variant="outline"
          disabled={mutations.retry.isPending}
          onClick={() => {
            void mutations.retry
              .mutateAsync(meeting.id)
              .then((updated) => onUpdated?.(updated))
              .catch(() => undefined);
          }}
        >
          重试纪要
        </Button>
      ) : null}
      <EndMeetingDialog
        meeting={meeting}
        open={endOpen}
        onOpenChange={setEndOpen}
        onEnded={onUpdated}
      />
      <MeetingParticipantsDialog
        meeting={meeting}
        open={peopleOpen}
        onOpenChange={setPeopleOpen}
        onUpdated={onUpdated}
      />
    </div>
  );
}
