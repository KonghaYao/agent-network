import { memo } from 'react';
import { AtSign, MoreHorizontal, Pin, PinOff, Reply, Send, Undo2 } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { getInitials } from '@/lib/utils/initials';
import { cn } from '@/lib/utils/cn';
import type { ChatMessage } from '../api/types';
import { isOptimisticMessage } from '../lib/optimistic';
import { formatMessageTime, type TimelineMessageRow } from '../lib/timeline-rows';
import { MessageAttachments } from './message-attachments';
import { MessageBody } from './message-body';
import { MessageDeliveries } from './message-deliveries';

interface MessageRowProps {
  readonly row: TimelineMessageRow;
  readonly highlighted: boolean;
  readonly roomId: string;
  readonly canPin: boolean;
  readonly canRecall: (message: ChatMessage) => boolean;
  readonly recipientNames: ReadonlyMap<string, string>;
  readonly onReply: (message: ChatMessage) => void;
  readonly onJumpToMessage: (messageId: string) => void;
  readonly onPin: (messageId: string) => void;
  readonly onUnpin: (messageId: string) => void;
  readonly onRecall: (message: ChatMessage) => void;
  readonly onCancelDelivery: (deliveryId: string) => void;
  readonly onRetryDelivery: (deliveryId: string, attempt: number) => void;
  readonly deliveryActionBusy: boolean;
}

/** V1 parity: a reply quote is a 120-character preview, never the body. */
const QUOTE_PREVIEW_MAX = 120;

function ReplyQuote({
  replyTo,
  quote,
  quoteRecalled,
  own,
  onJump,
}: {
  readonly replyTo: ChatMessage | null;
  readonly quote: ChatMessage['quote'] | null | undefined;
  readonly quoteRecalled: boolean;
  readonly own: boolean;
  readonly onJump: () => void;
}) {
  const sender =
    replyTo?.senderDisplayName ??
    (quote === null || quote === undefined ? null : quote.senderDisplayName);
  const preview =
    replyTo !== null
      ? replyTo.tombstone
        ? '消息已撤回'
        : replyTo.body.replace(/\s+/gu, ' ').trim().slice(0, QUOTE_PREVIEW_MAX)
      : quote !== null && quote !== undefined
        ? quote.preview
        : quoteRecalled
          ? '消息已撤回'
          : '引用了一条更早的消息';
  return (
    <button
      type="button"
      onClick={onJump}
      className={cn(
        'mb-1.5 block w-full rounded border-l-2 px-2 py-1 text-left text-[11px]',
        own ? 'border-primary-foreground/40 bg-primary-foreground/10' : 'border-border bg-muted/60',
      )}
      data-testid="reply-quote"
      data-quote-bounded={quote === null || quote === undefined ? 'true' : 'false'}
    >
      <span
        className={cn('block font-medium', own ? 'text-primary-foreground' : 'text-foreground')}
      >
        {sender === null ? '更早的消息' : `回复 ${sender}`}
      </span>
      <span
        className={cn(
          'block truncate',
          own ? 'text-primary-foreground/75' : 'text-muted-foreground',
        )}
      >
        {preview}
      </span>
    </button>
  );
}

export const MessageRow = memo(function MessageRow({
  row,
  highlighted,
  roomId,
  canPin,
  canRecall,
  recipientNames,
  onReply,
  onJumpToMessage,
  onPin,
  onUnpin,
  onRecall,
  onCancelDelivery,
  onRetryDelivery,
  deliveryActionBusy,
}: MessageRowProps) {
  const { message, isOwn, showSender, showTime, continuation, replyTo } = row;
  const time = formatMessageTime(message.createdAt);
  const optimistic = isOptimisticMessage(message) ? message : null;
  const showPinAction = canPin && !message.tombstone;
  const showRecallAction = canRecall(message);
  const showMenu = showPinAction || showRecallAction;

  return (
    <article
      data-message-row
      data-message-id={message.id}
      data-optimistic-state={optimistic?.optimisticState}
      aria-label={`${message.senderDisplayName} 的消息`}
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
          {message.replyToMessageId === null ? null : (
            <ReplyQuote
              replyTo={replyTo}
              quote={message.quote}
              quoteRecalled={message.quoteRecalled === true}
              own={isOwn}
              onJump={() => {
                if (message.replyToMessageId !== null) onJumpToMessage(message.replyToMessageId);
              }}
            />
          )}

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

        <div
          className={cn(
            'mt-0.5 flex items-center gap-1 px-1 text-[10px] text-muted-foreground transition-opacity',
            'opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100',
          )}
        >
          {!showTime ? <time dateTime={message.createdAt}>{time}</time> : null}
          {optimistic === null && !message.tombstone ? (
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
          {optimistic === null && showMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 text-muted-foreground"
                  aria-label={`${isOwn ? '我发的消息' : message.senderDisplayName} 的更多操作`}
                  data-testid={`message-menu-${message.id}`}
                >
                  <MoreHorizontal className="size-3" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align={isOwn ? 'end' : 'start'}>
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
