import { Link } from 'react-router-dom';
import { CalendarClock } from 'lucide-react';
import type { ChatMessage } from '@/features/messages/api/types';
import { MessageBody } from '@/features/messages/components/message-body';

export function MeetingSummaryMessage({ message }: { message: ChatMessage }) {
  return (
    <article
      className="max-w-xl min-w-0 rounded-xl border bg-card p-4"
      data-testid="meeting-summary-message"
    >
      <div className="flex items-center gap-2 text-sm font-semibold">
        <CalendarClock className="size-4" />
        会议纪要
      </div>
      <div className="mt-2 line-clamp-5 min-w-0 text-sm text-muted-foreground">
        <MessageBody message={message} />
      </div>
      {message.meetingId ? (
        <Link
          className="mt-3 inline-block text-sm font-medium text-primary underline-offset-4 hover:underline"
          to={`/meetings/${message.meetingId}`}
        >
          查看会议
        </Link>
      ) : null}
    </article>
  );
}
