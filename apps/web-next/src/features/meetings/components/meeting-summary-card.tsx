import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import type { MeetingDetailView } from '../api/types';
import { useMeetingMutations } from '../hooks/use-meeting-mutations';

export function MeetingSummaryCard({ meeting }: { meeting: MeetingDetailView }) {
  const [expanded, setExpanded] = useState(false);
  const summary = meeting.summary;
  const retry = useMeetingMutations().retry;

  let title = '纪要生成中…';
  if (summary.status === 'generating') title = 'Coordinator 正在整理纪要…';
  if (summary.status === 'ready') {
    title = summary.storage === 'library' ? '会议纪要' : '纪要已生成（未写入资料库）';
  }
  if (summary.status === 'failed') title = '纪要生成失败';

  return (
    <section
      className="mx-3 my-3 min-w-0 rounded-xl border bg-card p-4 sm:mx-4"
      data-testid="meeting-summary-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {meeting.capabilities.canRetrySummary ? (
          <Button
            size="sm"
            variant="outline"
            disabled={retry.isPending}
            onClick={() => void retry.mutateAsync(meeting.id).catch(() => undefined)}
          >
            {retry.isPending ? '重试中…' : '重试纪要'}
          </Button>
        ) : null}
      </div>
      {summary.status === 'pending' || summary.status === 'generating' ? (
        <div className="mt-3 h-12 animate-pulse rounded bg-muted" aria-hidden="true" />
      ) : null}
      {summary.errorMessage ? (
        <p className="mt-2 text-sm break-words text-destructive">
          {summary.errorCode ? `${summary.errorCode}: ` : ''}
          {summary.errorMessage}
        </p>
      ) : null}
      {summary.status === 'ready' && meeting.summaryMarkdown === null ? (
        <p className="mt-2 text-sm text-muted-foreground">本次会议没有发言记录</p>
      ) : null}
      {meeting.summaryMarkdown ? (
        <>
          <div
            className={`mt-3 overflow-hidden text-sm break-words whitespace-pre-wrap ${
              expanded ? '' : 'line-clamp-5'
            }`}
          >
            {meeting.summaryMarkdown}
          </div>
          <Button
            className="mt-2"
            size="sm"
            variant="ghost"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? '收起' : '展开纪要'}
          </Button>
        </>
      ) : null}
      {summary.storage === 'library' && meeting.projectId && summary.fileId ? (
        <p className="mt-2 text-xs break-all text-muted-foreground">
          {summary.libraryPath ?? '项目资料库'}
          <Button asChild variant="link" size="sm">
            <Link
              to={`/projects/${meeting.projectId}/library?path=/Deliverables&file=${summary.fileId}`}
            >
              在资料库打开
            </Link>
          </Button>
        </p>
      ) : null}
    </section>
  );
}
