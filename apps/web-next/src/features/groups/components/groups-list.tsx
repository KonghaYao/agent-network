import { ArrowRight, MessagesSquare, UsersRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import type { NetworkRoomSummary, ProjectRoomView } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';
import { formatAbsoluteTime, formatRelativeTime } from '@/lib/utils/format';
import {
  PROJECT_GROUP_STATUS_LABELS,
  projectGroupInitial,
  projectGroupTitle,
  roomSummaryFor,
} from '@/features/groups/lib/group-rules';

interface GroupsListProps {
  readonly rooms: readonly ProjectRoomView[];
  readonly summaries: readonly NetworkRoomSummary[] | undefined;
  readonly summariesPending: boolean;
  readonly summariesFailed: boolean;
}

export function GroupsList({
  rooms,
  summaries,
  summariesPending,
  summariesFailed,
}: GroupsListProps) {
  if (rooms.length === 0) {
    return (
      <div className="rounded-xl border border-dashed bg-muted/20 px-6 py-10 text-center">
        <MessagesSquare className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
        <p className="mt-3 text-sm font-medium">这个项目还没有关联群聊</p>
        <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
          建群需要在创建项目时勾选「同时创建项目群聊」，并至少选择 2 名项目成员（包含你）。
          已有群聊暂不能关联到项目，项目邀请被接受后也不会自动加入已有关联群。
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {summariesPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : null}
      {summariesFailed ? (
        <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          群聊概览加载失败，仍可进入消息页查看；成员数与最近消息暂不可用。
        </p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {rooms.map((room) => {
          const summary = roomSummaryFor(room.roomId, summaries);
          const title = projectGroupTitle(room, summary);
          const status = summary?.status ?? null;
          return (
            <li key={room.roomId}>
              <Link
                to={`/messages/${encodeURIComponent(room.roomId)}`}
                className="group flex items-start gap-3 rounded-xl border bg-card px-4 py-3 transition-colors hover:bg-accent/50"
              >
                <span
                  className={cn(
                    'mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl text-sm font-semibold',
                    'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
                  )}
                  aria-hidden="true"
                >
                  {projectGroupInitial(title)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{title}</span>
                    <Badge variant="outline" className="h-5 px-1.5 font-normal">
                      群聊
                    </Badge>
                    {status === null ? null : (
                      <Badge
                        variant={status === 'active' ? 'secondary' : 'muted'}
                        className="h-5 px-1.5 font-normal"
                      >
                        {PROJECT_GROUP_STATUS_LABELS[status]}
                      </Badge>
                    )}
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <UsersRound className="size-3" aria-hidden="true" />
                      {summary === null ? '成员数未知' : `${String(summary.memberCount)} 名成员`}
                    </span>
                    <span>关联于 {formatAbsoluteTime(room.linkedAt)}</span>
                  </span>
                  <span className="mt-1.5 block truncate text-xs text-muted-foreground">
                    {summary === null ? (
                      '最近消息需在消息页查看'
                    ) : summary.lastMessagePreview === null ? (
                      '还没有消息'
                    ) : (
                      <>
                        {summary.lastMessageSenderName === null
                          ? ''
                          : `${summary.lastMessageSenderName}：`}
                        {summary.lastMessagePreview}
                        {summary.lastMessageAt === null
                          ? ''
                          : ` · ${formatRelativeTime(summary.lastMessageAt)}`}
                      </>
                    )}
                  </span>
                </span>
                <span className="mt-1 inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground transition-colors group-hover:text-foreground">
                  打开消息
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
