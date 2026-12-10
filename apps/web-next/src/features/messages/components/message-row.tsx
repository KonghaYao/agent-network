import { memo, useState } from 'react';
import {
  AtSign,
  Copy,
  Forward,
  MoreHorizontal,
  PencilLine,
  Pin,
  PinOff,
  Reply,
  Send,
  Undo2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { getInitials } from '@/lib/utils/initials';
import { cn } from '@/lib/utils/cn';
import type { ChatMessage } from '../api/types';
import { copyText } from '../lib/clipboard';
import { isOptimisticMessage } from '../lib/optimistic';
import { buildQuoteCard, messageCopyText, type QuoteCardContent } from '../lib/quote';
import { readRecalledDraft } from '../lib/recalled-drafts';
import { formatMessageTime, type TimelineMessageRow } from '../lib/timeline-rows';
import { MessageAttachments } from './message-attachments';
import { MessageBody } from './message-body';
import { MessageDeliveries } from './message-deliveries';
import { MeetingSummaryMessage } from '@/features/meetings/components/meeting-summary-message';

interface MessageRowProps {
  readonly row: TimelineMessageRow;
  readonly highlighted: boolean;
  readonly roomId: string;
  readonly currentUserId: string;
  readonly canPin: boolean;
  readonly canRecall: (message: ChatMessage) => boolean;
  /** False for rooms where the viewer cannot post (V1 `read_only`). */
  readonly canReply: boolean;
  readonly canForward: boolean;
  readonly recipientNames: ReadonlyMap<string, string>;
  readonly onReply: (message: ChatMessage) => void;
  readonly onJumpToMessage: (messageId: string) => void;
  readonly onPin: (messageId: string) => void;
  readonly onUnpin: (messageId: string) => void;
  readonly onRecall: (message: ChatMessage) => void;
  readonly onForward: (message: ChatMessage) => void;
  readonly onReedit: (message: ChatMessage, body: string) => void;
  readonly onCancelDelivery: (deliveryId: string) => void;
  readonly onRetryDelivery: (deliveryId: string, attempt: number) => void;
  readonly deliveryActionBusy: boolean;
}

function ReplyQuote({
  content,
  onJump,
}: {
  readonly content: QuoteCardContent;
  readonly onJump: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onJump}
      title={`${content.senderLabel}：${content.preview}`}
      className="mt-1 block w-full max-w-full min-w-0 overflow-hidden rounded-md border-l-2 border-border bg-muted/50 px-2 py-1 text-left text-[11px] transition-colors hover:bg-muted"
      data-testid="reply-quote"
      data-quote-state={content.state}
    >
      <span className="block truncate">
        <span className="font-medium text-foreground/80">{content.senderLabel}：</span>
        <span className="text-muted-foreground">{content.preview}</span>
      </span>
    </button>
  );
}

export const MessageRow = memo(function MessageRow({
  row,
  highlighted,
  roomId,
  currentUserId,
  canPin,
  canRecall,
  canReply,
  canForward,
  recipientNames,
  onReply,
  onJumpToMessage,
  onPin,
  onUnpin,
  onRecall,
  onForward,
  onReedit,
  onCancelDelivery,
  onRetryDelivery,
  deliveryActionBusy,
}: MessageRowProps) {
  const { message, isOwn, showSender, showTime, continuation, replyTo } = row;
  const time = formatMessageTime(message.createdAt);
  const optimistic = isOptimisticMessage(message) ? message : null;
  const [menuOpen, setMenuOpen] = useState(false);
  const showPinAction = canPin && !message.tombstone;
  const showRecallAction = canRecall(message);
  const isMeetingSummary = message.systemKind === 'meeting_summary';
  const showReplyAction =
    canReply && !message.tombstone && optimistic === null && !isMeetingSummary;
  const reeditBody =
    message.tombstone && isOwn && canReply ? readRecalledDraft(currentUserId, message.id) : null;
  const hasMenu = optimistic === null && (!message.tombstone || reeditBody !== null);
  const quote =
    message.replyToMessageId === null
      ? null
      : buildQuoteCard({
          replyTo,
          quote: message.quote,
          quoteRecalled: message.quoteRecalled === true,
          currentUserId,
        });

  const handleCopy = async () => {
    try {
      await copyText(messageCopyText(message));
      toast.success('已复制');
    } catch (error) {
      toast.error(
        error instanceof Error && error.message.length > 0
          ? error.message
          : '复制失败，请手动选择文字复制。',
      );
    }
  };

  return (
    <article
      data-message-row
      data-message-id={message.id}
      data-optimistic-state={optimistic?.optimisticState}
      aria-label={`${message.senderDisplayName} 的消息`}
      onContextMenu={(event) => {
        if (!hasMenu) return;
        const target = event.target as HTMLElement | null;
        if (target !== null && target.closest('a,button,input,textarea,select') !== null) return;
        event.preventDefault();
        setMenuOpen(true);
      }}
      className={cn(
        'group flex w-full gap-2 px-3 sm:px-5',
        isOwn ? 'flex-row-reverse' : 'flex-row',
        continuation ? 'mt-0.5' : 'mt-3',
        highlighted && 'rounded-lg bg-amber-200/40 ring-2 ring-amber-400/60 dark:bg-amber-400/10',
      )}
    >
      <div className="w-9 shrink-0 pt-0.5">
        {!isOwn && showSender ? (
          <Avatar className="size-9">
            <AvatarFallback>{getInitials(message.senderDisplayName)}</AvatarFallback>
          </Avatar>
        ) : null}
      </div>

      <div className={cn('flex max-w-[78%] min-w-0 flex-col', isOwn ? 'items-end' : 'items-start')}>
        {showSender ? (
          <div className="mb-1 flex items-center gap-1.5 px-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              {isOwn ? '我' : message.senderDisplayName}
            </span>
            {message.senderKind === 'agent' && !isOwn ? (
              <Badge variant="muted" className="h-4 px-1.5 text-[9px]">
                Agent
              </Badge>
            ) : null}
            {message.pinned ? (
              <Pin className="size-3 text-amber-600 dark:text-amber-400" aria-label="已置顶" />
            ) : null}
            {showTime ? (
              <time dateTime={message.createdAt} className="text-[10px] text-muted-foreground/80">
                {time}
              </time>
            ) : null}
          </div>
        ) : null}

        <div
          data-testid="message-bubble"
          className={cn(
            'max-w-full rounded-2xl border px-3.5 py-2.5 shadow-xs',
            isOwn
              ? 'rounded-tr-md border-primary bg-primary text-primary-foreground'
              : 'rounded-tl-md border-border bg-card text-card-foreground',
            optimistic?.optimisticState === 'sending' && 'opacity-70',
            optimistic?.optimisticState === 'failed' &&
              'border-destructive/60 ring-1 ring-destructive/30',
          )}
        >
          {message.tombstone ? (
            <p
              className={cn(
                'flex items-center gap-1 text-[12px] italic',
                isOwn ? 'text-primary-foreground/70' : 'text-muted-foreground',
              )}
              data-testid="message-tombstone"
            >
              <Undo2 className="size-3" aria-hidden="true" />
              消息已撤回
            </p>
          ) : message.systemKind === 'meeting_summary' ? (
            <MeetingSummaryMessage message={message} />
          ) : (
            <>
              <MessageBody message={message} />

              <MessageAttachments roomId={roomId} attachments={message.attachments} />

              {message.targets.length > 0 ? (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {message.targets.map((target) => (
                    <span
                      key={target.userId}
                      className={cn(
                        'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]',
                        isOwn
                          ? 'bg-primary-foreground/15 text-primary-foreground'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {target.invoke ? (
                        <Send className="size-2.5" aria-hidden="true" />
                      ) : (
                        <AtSign className="size-2.5" aria-hidden="true" />
                      )}
                      {target.displayName}
                      {target.invoke ? ' · 派活' : ''}
                    </span>
                  ))}
                </div>
              ) : null}

              {isOwn &&
              message.deliveryStates !== null &&
              message.deliveryStates !== undefined &&
              message.deliveryStates.total > 0 ? (
                <MessageDeliveries
                  states={message.deliveryStates}
                  recipientNames={recipientNames}
                  actions={{
                    onCancel: onCancelDelivery,
                    onRetry: onRetryDelivery,
                    busy: deliveryActionBusy,
                  }}
                />
              ) : null}
            </>
          )}

          {optimistic === null ? null : (
            <p
              className={cn(
                'mt-1.5 text-[10px]',
                optimistic.optimisticState === 'failed'
                  ? 'text-destructive'
                  : 'text-primary-foreground/70',
              )}
              role={optimistic.optimisticState === 'failed' ? 'alert' : undefined}
            >
              {optimistic.optimisticState === 'failed'
                ? (optimistic.optimisticError ?? '发送失败，可在输入框重试')
                : '发送中…'}
            </p>
          )}
        </div>

        {quote === null ? null : (
          <ReplyQuote
            content={quote}
            onJump={() => {
              if (message.replyToMessageId !== null) onJumpToMessage(message.replyToMessageId);
            }}
          />
        )}

        <div className="mt-0.5 flex items-center gap-1 px-1 text-[10px] text-muted-foreground">
          {!showTime ? <time dateTime={message.createdAt}>{time}</time> : null}
          {showReplyAction ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-6 text-muted-foreground"
              aria-label={`回复 ${isOwn ? '我发的消息' : message.senderDisplayName}`}
              onClick={() => {
                onReply(message);
              }}
            >
              <Reply className="size-3" aria-hidden="true" />
            </Button>
          ) : null}
          {hasMenu ? (
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 text-muted-foreground"
                  aria-label={`${isOwn ? '我发的消息' : message.senderDisplayName} 的更多操作`}
                  aria-haspopup="menu"
                  data-testid={`message-menu-${message.id}`}
                >
                  <MoreHorizontal className="size-3" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align={isOwn ? 'end' : 'start'}>
                {showReplyAction ? (
                  <DropdownMenuItem
                    data-testid="message-action-reply"
                    onSelect={() => {
                      onReply(message);
                    }}
                  >
                    <Reply />
                    回复
                  </DropdownMenuItem>
                ) : null}
                {message.tombstone ? null : (
                  <DropdownMenuItem
                    data-testid="message-action-copy"
                    onSelect={() => {
                      void handleCopy();
                    }}
                  >
                    <Copy />
                    复制
                  </DropdownMenuItem>
                )}
                {message.tombstone || isMeetingSummary || !canForward ? null : (
                  <DropdownMenuItem
                    data-testid="message-action-forward"
                    onSelect={() => {
                      onForward(message);
                    }}
                  >
                    <Forward />
                    转发
                  </DropdownMenuItem>
                )}
                {reeditBody === null ? null : (
                  <DropdownMenuItem
                    data-testid="message-action-reedit"
                    onSelect={() => {
                      onReedit(message, reeditBody);
                    }}
                  >
                    <PencilLine />
                    再次编辑
                  </DropdownMenuItem>
                )}
                {showPinAction || showRecallAction ? <DropdownMenuSeparator /> : null}
                {showPinAction ? (
                  message.pinned ? (
                    <DropdownMenuItem
                      onSelect={() => {
                        onUnpin(message.id);
                      }}
                    >
                      <PinOff />
                      取消置顶
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem
                      onSelect={() => {
                        onPin(message.id);
                      }}
                    >
                      <Pin />
                      置顶消息
                    </DropdownMenuItem>
                  )
                ) : null}
                {showRecallAction ? (
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => {
                      onRecall(message);
                    }}
                  >
                    <Undo2 />
                    撤回
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>
    </article>
  );
});
