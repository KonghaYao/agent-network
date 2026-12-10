import { Badge } from '@/components/ui/badge';
import type { MeetingDetailView } from '../api/types';

export function ArchivedBanner({ meeting }: { meeting: MeetingDetailView }) {
  return (
    <div
      className="mx-3 my-2 flex min-w-0 flex-wrap items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs sm:mx-4"
      data-testid="meeting-archived-banner"
    >
      <Badge variant="muted">已归档</Badge>
      <span className="min-w-0 break-words">
        会议已结束
        {meeting.endedAt ? ` · ${new Date(meeting.endedAt).toLocaleString()}` : ''}
        {meeting.endedByName ? ` · 由 ${meeting.endedByName} 结束` : ''}
      </span>
      <span className="text-muted-foreground">记录只读</span>
    </div>
  );
}
