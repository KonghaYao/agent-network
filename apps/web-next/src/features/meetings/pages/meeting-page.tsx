import { ArrowLeft, UsersRound } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { meQueryOptions } from '@/features/auth/api';
import { ChatPane } from '@/features/messages/components/chat-pane';
import { meetingDetailQueryOptions } from '../api/query-options';
import { MeetingSummaryCard } from '../components/meeting-summary-card';

export function MeetingPage() {
  const { meetingId = '' } = useParams();
  const query = useQuery(meetingDetailQueryOptions(meetingId));
  const me = useQuery(meQueryOptions);

  if (query.isPending) {
    return (
      <div className="p-8 text-sm text-muted-foreground" data-testid="meeting-loading">
        正在加载会议…
      </div>
    );
  }
  if (query.isError) {
    return (
      <div role="alert" className="m-6 min-w-0 rounded-lg border p-5" data-testid="meeting-error">
        <p className="break-words text-destructive">{query.error.message}</p>
        <Button className="mt-3" variant="outline" onClick={() => void query.refetch()}>
          重试
        </Button>
      </div>
    );
  }

  const meeting = query.data;
  const statusLabel = meeting.status === 'active' ? '进行中' : '已归档';

  if (meeting.capabilities.canReadTranscript) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-col" data-testid="meeting-participant-page">
        <ChatPane
          key={meeting.roomId}
          roomId={meeting.roomId}
          currentUserId={me.data?.user.id ?? ''}
          currentUserName={me.data?.user.displayName ?? ''}
          meeting={meeting}
        />
      </div>
    );
  }

  return (
    <main
      className="mx-auto grid w-full max-w-3xl min-w-0 gap-4 overflow-x-hidden p-4 sm:p-8"
      data-testid="meeting-observer-page"
    >
      <header className="flex min-w-0 items-start gap-3">
        <Button asChild variant="ghost" size="icon">
          <Link to={`/messages/${meeting.parentRoomId}`} aria-label="返回主群">
            <ArrowLeft />
          </Link>
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold break-words">{meeting.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {meeting.participantCount} 位参与者 · {meeting.createdByName} 发起
          </p>
        </div>
        <Badge variant="muted">{statusLabel}</Badge>
      </header>
      <p className="rounded-lg border bg-muted/30 p-4 text-sm">
        你不是本场会议的参与者，只能查看会议纪要
      </p>
      <MeetingSummaryCard meeting={meeting} />
      <section className="min-w-0 rounded-lg border p-4">
        <h2 className="mb-3 flex items-center gap-2 text-sm font-medium">
          <UsersRound />
          参与者
        </h2>
        <ul className="flex flex-wrap gap-2">
          {meeting.participants
            .filter((person) => person.leftAt === null)
            .map((person) => (
              <li key={person.userId} className="rounded-full bg-muted px-3 py-1 text-xs">
                {person.displayName}
              </li>
            ))}
        </ul>
      </section>
    </main>
  );
}
