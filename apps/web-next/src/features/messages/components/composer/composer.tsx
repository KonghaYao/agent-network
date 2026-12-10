import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { AtSign, Paperclip, Send, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils/cn';
import type { RoomKind } from '@/lib/api/types';
import type { MentionSuggestion, ChatMessage, RoomMember } from '../../api/types';
import type { PickableMember } from '../../hooks/use-composer';
import { useComposer, type ComposerReedit } from '../../hooks/use-composer';
import { ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_MIB_LABEL } from '../../lib/attachment';
import { MESSAGE_BODY_MAX, type OutgoingMessage, type ReplyTarget } from '../../lib/composer-draft';
import { AttachmentTray } from './attachment-tray';
import { MentionPicker } from './mention-picker';
import { ReplyBar } from './reply-bar';
import { ReferenceBar } from './reference-bar';
import type { TaskReference } from '../../lib/task-reference';
import { TargetChips } from './target-chips';

interface ComposerProps {
  readonly roomId: string;
  readonly roomKind?: RoomKind;
  readonly roomMembers?: readonly RoomMember[];
  readonly loadedMessages?: readonly ChatMessage[];
  readonly currentUserKind?: 'human' | 'agent';
  readonly members: readonly PickableMember[];
  readonly currentUserId: string;
  readonly mentionSuggestions?: readonly MentionSuggestion[];
  readonly mentionSuggestionsLoading?: boolean;
  /** Direct-chat Agent peer: every message dispatches work to it. */
  readonly autoInvokeAgent?: PickableMember | null;
  readonly initialInvokeAgents?: readonly PickableMember[];
  readonly allowAttachments?: boolean;
  readonly replyTo: ReplyTarget | null;
  readonly reedit?: ComposerReedit | null;
  readonly taskReference?: TaskReference | null;
  readonly onConsumeTaskReference?: () => void;
  readonly sending: boolean;
  readonly onCancelReply: () => void;
  readonly onSend: (outgoing: OutgoingMessage) => Promise<void>;
}

const TEXTAREA_MIN_HEIGHT = 38;
const TEXTAREA_LINE_HEIGHT = 20;
const TEXTAREA_MAX_LINES = 4;
const CHARS_COUNTER_THRESHOLD = MESSAGE_BODY_MAX - 2_000;

export function Composer({
  roomId,
  roomKind,
  roomMembers,
  loadedMessages,
  currentUserKind,
  members,
  currentUserId,
  mentionSuggestions = [],
  mentionSuggestionsLoading = false,
  autoInvokeAgent = null,
  initialInvokeAgents = [],
  allowAttachments = true,
  replyTo,
  reedit = null,
  taskReference = null,
  onConsumeTaskReference,
  sending,
  onCancelReply,
  onSend,
}: ComposerProps) {
  const composer = useComposer({
    roomId,
    roomKind,
    roomMembers,
    loadedMessages,
    currentUserKind,
    members,
    currentUserId,
    mentionSuggestions,
    autoInvokeAgent,
    initialInvokeAgents,
    replyTo,
    reedit,
    taskReference,
    onConsumeTaskReference,
    sending,
    onCancelReply,
    onSend,
  });
  const { textareaRef, picker, attachments } = composer;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (element === null) return;
    element.style.height = 'auto';
    const maxHeight = TEXTAREA_MIN_HEIGHT + (TEXTAREA_MAX_LINES - 1) * TEXTAREA_LINE_HEIGHT;
    element.style.height = `${String(
      Math.min(maxHeight, Math.max(TEXTAREA_MIN_HEIGHT, element.scrollHeight)),
    )}px`;
  }, [composer.body, textareaRef]);

  const closePicker = () => {
    composer.closePicker();
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void composer.submit();
  };

  return (
    <div
      className="relative min-w-0 shrink-0 border-t bg-background"
      data-testid="composer"
      onDragEnter={(event) => {
        if (!allowAttachments || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (!allowAttachments || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!allowAttachments) return;
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (!allowAttachments) return;
        const files = Array.from(event.dataTransfer.files);
        if (files.length > 0) attachments.addFiles(files);
      }}
    >
      {dragging ? (
        <div
          className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-t-xl border-2 border-dashed border-primary/50 bg-background/85 text-xs font-medium text-primary"
          data-testid="composer-drop-hint"
        >
          松开鼠标，添加到这条消息
        </div>
      ) : null}

      {allowAttachments ? (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          data-testid="attachment-input"
          aria-label="添加附件"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            attachments.addFiles(files);
          }}
        />
      ) : null}
      {composer.error === null ? null : (
        <div
          className="flex items-start gap-2 border-b border-destructive/20 bg-destructive/5 px-3 py-2 text-[11px] text-destructive"
          role="alert"
          data-testid="composer-error"
        >
          <span className="min-w-0 flex-1">{composer.error}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-[11px] text-destructive"
            onClick={() => {
              void composer.submit();
            }}
          >
            重试发送
          </Button>
        </div>
      )}

      {replyTo === null ? null : <ReplyBar replyTo={replyTo} onCancel={onCancelReply} />}
      {composer.reference === null ? null : (
        <ReferenceBar reference={composer.reference} onCancel={composer.cancelReference} />
      )}

      {attachments.attachmentError === null ? null : (
        <div
          className="flex items-start gap-2 border-b border-destructive/20 bg-destructive/5 px-3 py-2 text-[11px] text-destructive"
          role="alert"
          data-testid="attachment-error"
        >
          <span className="min-w-0 flex-1">{attachments.attachmentError}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-[11px] text-destructive"
            onClick={attachments.clearAttachmentError}
          >
            知道了
          </Button>
        </div>
      )}

      <AttachmentTray
        attachments={allowAttachments ? attachments.attachments : []}
        disabled={sending || !allowAttachments}
        onRemove={attachments.remove}
        onRetry={attachments.retry}
      />

      <TargetChips
        targets={composer.targets}
        onRemove={(target, mode) => {
          composer.removeTarget(target, mode);
        }}
      />

      <form
        className="px-2 pt-2 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-3"
        onSubmit={submit}
        aria-label="发送消息"
      >
        {picker === null ? null : (
          <MentionPicker
            mode={picker.mode}
            options={composer.options}
            suggestionsLoading={mentionSuggestionsLoading}
            query={picker.query}
            activeIndex={composer.activeIndex}
            selected={composer.targets}
            autoFocusSearch={picker.triggerStart === null}
            onQueryChange={composer.setPickerQuery}
            onActiveIndexChange={composer.setActiveIndex}
            onSelect={composer.chooseMember}
            onClose={closePicker}
            onKeyDown={composer.handlePickerKeyDown}
          />
        )}

        <div
          className={cn(
            'rounded-xl border bg-muted/20 shadow-xs transition-colors',
            composer.error === null ? 'border-border' : 'border-destructive/40',
            'focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20',
          )}
        >
          <label htmlFor="composer-body" className="sr-only">
            消息正文
          </label>
          <textarea
            id="composer-body"
            ref={textareaRef}
            value={composer.body}
            rows={1}
            maxLength={MESSAGE_BODY_MAX}
            placeholder="输入消息，Enter 发送，Shift+Enter 换行"
            aria-label="消息正文"
            enterKeyHint="send"
            disabled={sending}
            onChange={composer.handleBodyChange}
            onKeyDown={composer.handleKeyDown}
            onCompositionStart={composer.handleCompositionStart}
            onCompositionEnd={composer.handleCompositionEnd}
            onPaste={(event) => {
              if (!allowAttachments) return;
              const files = Array.from(event.clipboardData.files);
              if (files.length === 0) return;
              event.preventDefault();
              attachments.addFiles(files);
            }}
            className="block max-h-[98px] min-h-[38px] w-full resize-none overflow-y-auto bg-transparent px-3 pt-2.5 pb-1 text-[16px] leading-5 outline-none placeholder:text-muted-foreground disabled:opacity-60 sm:text-[13px]"
          />

          <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1.5">
            {allowAttachments ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
                onClick={() => {
                  fileInputRef.current?.click();
                }}
                disabled={sending || !attachments.canAddMore}
                aria-label="添加附件"
                title={`最多 ${String(ATTACHMENT_MAX_COUNT)} 个附件，单个不超过 ${ATTACHMENT_MAX_MIB_LABEL}`}
                data-testid="attachment-pick"
              >
                <Paperclip className="size-3.5" aria-hidden="true" />
                附件
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
              onClick={() => {
                composer.openPicker('mention');
              }}
              disabled={sending}
              aria-label="提醒成员"
            >
              <AtSign className="size-3.5" aria-hidden="true" />@ 提醒
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
              onClick={() => {
                composer.openPicker('invoke');
              }}
              disabled={sending}
              aria-label="请求 Agent 处理"
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              请求处理
            </Button>

            <label className="ml-1 flex items-center gap-1 text-[10px] text-muted-foreground">
              <span className="sr-only">消息格式</span>
              <select
                value={composer.bodyFormat}
                onChange={(event) => {
                  composer.setBodyFormat(event.target.value === 'text' ? 'text' : 'markdown');
                }}
                disabled={sending}
                aria-label="消息格式"
                className="h-7 rounded border bg-background px-1 text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
              >
                <option value="markdown">Markdown</option>
                <option value="text">纯文本</option>
              </select>
            </label>

            {composer.charCount > CHARS_COUNTER_THRESHOLD ? (
              <span className="ml-auto text-[10px] text-amber-600 tabular-nums dark:text-amber-400">
                {composer.charCount}/{MESSAGE_BODY_MAX}
              </span>
            ) : null}

            <Button
              type="submit"
              size="sm"
              className="ml-auto h-8 gap-1.5 px-3"
              disabled={!composer.canSend}
            >
              <Send className="size-3.5" aria-hidden="true" />
              {sending ? '发送中…' : composer.invokeCount > 0 ? '发送并派活' : '发送'}
            </Button>
          </div>
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-2 px-1 text-[10px] text-muted-foreground">
          <span>Enter 发送 · Shift+Enter 换行</span>
          {composer.invokeCount > 0 ? (
            <span className="text-primary">将为 {composer.invokeCount} 个 Agent 创建处理请求</span>
          ) : (
            <span>正文 @Agent 也会派活；@人类只提醒；建议使用完整显示名或选择器</span>
          )}
        </div>
      </form>
    </div>
  );
}
