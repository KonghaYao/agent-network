import type { ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  LoaderCircle,
  MessageSquareDashed,
  RotateCcw,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

export function ChatPaneSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-col bg-muted/20" aria-busy="true">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b bg-background px-3">
        <Skeleton className="size-9 rounded-full" />
        <div className="space-y-2">
          <Skeleton className="h-3.5 w-36" />
          <Skeleton className="h-2.5 w-24" />
        </div>
      </div>
      <div className="flex flex-1 flex-col justify-end gap-4 p-4">
        <Skeleton className="h-14 w-2/3 rounded-2xl" />
        <Skeleton className="ml-auto h-12 w-1/2 rounded-2xl" />
        <Skeleton className="h-20 w-3/5 rounded-2xl" />
      </div>
      <div className="h-20 shrink-0 border-t bg-background" />
    </div>
  );
}

interface ChatErrorStateProps {
  readonly title: string;
  readonly description: string;
  readonly onRetry?: () => void;
  readonly embedded?: boolean;
}

export function ChatErrorState({
  title,
  description,
  onRetry,
  embedded = false,
}: ChatErrorStateProps) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-muted/20">
      {embedded ? null : (
        <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background px-3">
          <Button asChild variant="ghost" size="icon-sm" aria-label="返回会话列表">
            <Link to="/messages">
              <ArrowLeft />
            </Link>
          </Button>
          <span className="text-sm font-medium">消息</span>
        </header>
      )}
      <div className="grid flex-1 place-items-center px-6 py-10">
        <div className="max-w-sm text-center">
          <div className="mx-auto grid size-11 place-items-center rounded-xl border bg-card text-muted-foreground">
            <AlertTriangle className="size-5" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-sm font-semibold">{title}</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
          <div className="mt-5 flex items-center justify-center gap-2">
            {onRetry === undefined ? null : (
              <Button variant="outline" size="sm" onClick={onRetry}>
                <RotateCcw />
                重试
              </Button>
            )}
            {embedded ? null : (
              <Button asChild variant="ghost" size="sm">
                <Link to="/messages">返回会话列表</Link>
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function TimelineLoading() {
  return (
    <div className="flex h-full flex-col justify-end gap-4 p-4" aria-busy="true">
      <div className="flex items-end gap-2">
        <Skeleton className="size-9 shrink-0 rounded-full" />
        <Skeleton className="h-16 w-3/5 rounded-2xl" />
      </div>
      <Skeleton className="ml-auto h-12 w-1/2 rounded-2xl" />
      <Skeleton className="h-20 w-2/3 rounded-2xl" />
    </div>
  );
}

export function TimelineErrorState({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div className="grid h-full place-items-center px-6 py-10">
      <div className="max-w-xs text-center">
        <div className="mx-auto grid size-11 place-items-center rounded-xl border bg-card text-destructive">
          <AlertTriangle className="size-5" aria-hidden="true" />
        </div>
        <p className="mt-4 text-sm font-medium">消息加载失败</p>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          历史消息暂时不可用，请稍后重试。
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={onRetry}>
          <RotateCcw />
          重试
        </Button>
      </div>
    </div>
  );
}

export function EmptyTimeline() {
  return (
    <div className="grid h-full place-items-center px-6 py-10">
      <div className="max-w-xs text-center">
        <div className="mx-auto grid size-11 place-items-center rounded-xl border bg-card text-muted-foreground">
          <MessageSquareDashed className="size-5" aria-hidden="true" />
        </div>
        <p className="mt-4 text-sm font-medium">还没有消息</p>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          这个会话还没有消息。发送第一条消息开始协作吧。
        </p>
      </div>
    </div>
  );
}

interface ChatBannerProps {
  readonly tone?: 'error' | 'info';
  readonly children: ReactNode;
  readonly action?: ReactNode;
}

export function ChatBanner({ tone = 'info', children, action }: ChatBannerProps) {
  return (
    <div
      role="status"
      className={
        tone === 'error'
          ? 'flex shrink-0 items-center gap-2 border-b border-destructive/20 bg-destructive/5 px-4 py-2 text-xs text-destructive'
          : 'flex shrink-0 items-center gap-2 border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground'
      }
    >
      <span className="flex-1">{children}</span>
      {action}
    </div>
  );
}

export function InlineLoader({ label }: { readonly label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
      <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
      {label}
    </span>
  );
}
