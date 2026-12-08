import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import type { PersonKind } from '@/lib/api/types';
import type { MessageBodyFormat } from '../api/types';
import {
  canonicalSendKey,
  clearComposerDraft,
  countInvokeTargets,
  emptyComposerDraft,
  ensureSendIdentity,
  INVOKE_TARGETS_MAX,
  mergeAutoInvokeTarget,
  mergeReplyAgentTarget,
  readComposerDraft,
  setTargetMode,
  validateInvokeTargets,
  writeComposerDraft,
  type ComposerTarget,
  type OutgoingMessage,
  type ReplyTarget,
  type SendIdentity,
} from '../lib/composer-draft';
import { describeMessageError } from '../lib/message-errors';
import { appendMention } from '../lib/reply-target';
import { useAttachmentUpload } from './use-attachment-upload';

export type PickerMode = 'mention' | 'invoke';

export interface PickableMember {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
}

interface PickerState {
  readonly mode: PickerMode;
  readonly query: string;
  /** Start of the typed `@query` token; null when opened from the toolbar. */
  readonly triggerStart: number | null;
  readonly triggerEnd: number | null;
}

interface UseComposerOptions {
  readonly roomId: string;
  readonly members: readonly PickableMember[];
  readonly currentUserId: string;
  /** Peer Agent of a direct room; messages to it always dispatch work. */
  readonly autoInvokeAgent?: PickableMember | null;
  readonly replyTo: ReplyTarget | null;
  readonly sending: boolean;
  readonly onCancelReply: () => void;
  readonly onSend: (outgoing: OutgoingMessage) => Promise<void>;
}

const PICKER_RESULT_MAX = 8;

function filterMembers(
  members: readonly PickableMember[],
  currentUserId: string,
  mode: PickerMode | null,
  query: string,
): PickableMember[] {
  const normalized = query.trim().toLocaleLowerCase('zh-CN');
  return members
    .filter((member) => member.userId !== currentUserId)
    .filter((member) => mode !== 'invoke' || member.kind === 'agent')
    .filter(
      (member) =>
        normalized.length === 0 ||
        member.displayName.toLocaleLowerCase('zh-CN').includes(normalized),
    )
    .slice(0, PICKER_RESULT_MAX);
}

export function useComposer({
  roomId,
  members,
  currentUserId,
  autoInvokeAgent = null,
  replyTo,
  sending,
  onCancelReply,
  onSend,
}: UseComposerOptions) {
  const initial = useMemo(() => readComposerDraft(roomId) ?? emptyComposerDraft(), [roomId]);
  const [body, setBody] = useState(initial.body);
  const [bodyFormat, setBodyFormatState] = useState<MessageBodyFormat>(initial.bodyFormat);
  const [targets, setTargets] = useState<readonly ComposerTarget[]>(initial.targets);
  const [identity, setIdentity] = useState<SendIdentity | null>(initial.identity);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const attachments = useAttachmentUpload({ roomId });

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);
  const compositionEndedAtRef = useRef<number | null>(null);
  const submittingRef = useRef(false);
  const handledReplyRef = useRef<ReplyTarget | null>(null);

  /**
   * V1 parity: replying to an Agent prefills `@name` and registers invoke.
   * The effect is keyed by the reply object, so cancelling and replying to the
   * same message again re-applies, but manually deleting the token does not
   * bring it back on the next render.
   */
  useEffect(() => {
    const reply = replyTo;
    if (reply === null || handledReplyRef.current === reply) return;
    handledReplyRef.current = reply;
    const mention = reply.mention;
    if (mention === undefined || mention === null) return;
    if (mention.userId === currentUserId) return;
    // V1's Composer prefills the reply mention in an effect. The reply object
    // is a local UI event, not an external store, so a synchronous update is
    // intentional and bounded to one new reply selection.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTargets((current) =>
      mergeReplyAgentTarget(current, {
        userId: mention.userId,
        displayName: mention.displayName,
        kind: 'agent',
      }),
    );
    setBody((current) => appendMention(current, mention.displayName));
  }, [currentUserId, replyTo]);

  useEffect(() => {
    writeComposerDraft(roomId, { body, bodyFormat, targets, replyTo, identity });
  }, [body, bodyFormat, identity, replyTo, roomId, targets]);

  const options = useMemo(
    () => filterMembers(members, currentUserId, picker?.mode ?? null, picker?.query ?? ''),
    [currentUserId, members, picker?.mode, picker?.query],
  );

  const safeActiveIndex = options.length === 0 ? 0 : activeIndex % options.length;
  // Direct chats with an Agent dispatch work without an explicit `@` or the
  // "请求处理" button, matching V1. Explicit targets are never duplicated.
  const payloadTargets = useMemo(
    () => mergeAutoInvokeTarget(targets, autoInvokeAgent),
    [autoInvokeAgent, targets],
  );
  const invokeCount = countInvokeTargets(payloadTargets);
  const canSend =
    (body.trim().length > 0 || attachments.ready.length > 0) &&
    !sending &&
    !attachments.uploading &&
    !attachments.hasFailed;
  const charCount = body.length;

  const handleBodyChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const value = event.target.value;
      const caret = event.target.selectionStart ?? value.length;
      setBody(value);
      setError(null);

      // Open the mention picker only for a freshly typed `@` at a word
      // boundary. Targets are still explicit choices, not parsed from text.
      const match = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
      if (match !== null) {
        const query = match[1] ?? '';
        setPicker({
          mode: 'mention',
          query,
          triggerStart: caret - query.length - 1,
          triggerEnd: caret,
        });
        setActiveIndex(0);
      } else if (picker !== null && picker.triggerStart !== null) {
        setPicker(null);
      }
    },
    [picker],
  );

  const setBodyFormat = useCallback((next: MessageBodyFormat) => {
    setBodyFormatState(next);
    setError(null);
  }, []);

  const toggleTarget = useCallback(
    (member: PickableMember, mode: PickerMode): boolean => {
      setError(null);
      if (mode === 'invoke' && member.kind !== 'agent') {
        setError('只有 Agent 可以被派活；人类成员只能提醒。');
        return false;
      }
      const existing = targets.find((target) => target.userId === member.userId);
      const grantsInvoke = mode === 'invoke' || member.kind === 'agent';
      if (
        grantsInvoke &&
        existing?.invoke !== true &&
        countInvokeTargets(payloadTargets) >= INVOKE_TARGETS_MAX
      ) {
        setError(`一次最多派活给 ${String(INVOKE_TARGETS_MAX)} 个 Agent，请先移除一个目标。`);
        return false;
      }
      setTargets((current) => setTargetMode(current, member, mode));
      return true;
    },
    [payloadTargets, targets],
  );

  const removeTarget = useCallback((member: PickableMember, mode: PickerMode) => {
    setError(null);
    setTargets((current) =>
      current
        .map((target) =>
          target.userId === member.userId
            ? {
                ...target,
                mention: mode === 'mention' ? false : target.mention,
                invoke: mode === 'invoke' ? false : target.invoke,
              }
            : target,
        )
        .filter((target) => target.mention || target.invoke),
    );
  }, []);

  const closePicker = useCallback(() => setPicker(null), []);

  const openPicker = useCallback((mode: PickerMode) => {
    setError(null);
    setPicker({ mode, query: '', triggerStart: null, triggerEnd: null });
    setActiveIndex(0);
  }, []);

  const setPickerQuery = useCallback((query: string) => {
    setPicker((current) => (current === null ? current : { ...current, query }));
    setActiveIndex(0);
  }, []);

  const chooseMember = useCallback(
    (member: PickableMember) => {
      if (picker === null) return;
      const mode = picker.mode;
      const existing = targets.find((target) => target.userId === member.userId);
      const addingMention = mode === 'mention' && existing?.mention !== true;
      // Re-selecting an already dispatched Agent must not remove the
      // assignment; the chips own removal.
      if (mode === 'invoke' && existing?.invoke === true) {
        setPicker(null);
        return;
      }
      if (!toggleTarget(member, mode)) return;

      if (!addingMention) {
        setPicker(null);
        return;
      }

      const textarea = textareaRef.current;
      let nextBody = body;
      let caret = body.length;

      if (picker.triggerStart !== null) {
        const start = Math.min(picker.triggerStart, body.length);
        const naturalEnd = start + 1 + picker.query.length;
        const fallbackEnd = Math.max(picker.triggerEnd ?? naturalEnd, naturalEnd);
        const end = Math.min(Math.max(start, fallbackEnd), body.length);
        const token = `@${member.displayName} `;
        nextBody = `${body.slice(0, start)}${token}${body.slice(end)}`;
        caret = start + token.length;
      } else {
        const start = textarea?.selectionStart ?? body.length;
        const end = textarea?.selectionEnd ?? start;
        const before = body.slice(0, start);
        const prefix = before === '' || /\s$/.test(before) ? '' : ' ';
        const token = `${prefix}@${member.displayName} `;
        nextBody = `${before}${token}${body.slice(end)}`;
        caret = start + token.length;
      }

      setBody(nextBody);
      setPicker(null);
      requestAnimationFrame(() => {
        const element = textareaRef.current;
        if (element === null) return;
        element.focus();
        element.setSelectionRange(caret, caret);
      });
    },
    [body, picker, targets, toggleTarget],
  );

  const moveActive = useCallback(
    (delta: number) => {
      if (options.length === 0) return;
      setActiveIndex((current) => (current + delta + options.length) % options.length);
    },
    [options.length],
  );

  const handlePickerKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveActive(1);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveActive(-1);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        closePicker();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        const option = options[safeActiveIndex];
        if (option !== undefined) chooseMember(option);
      }
    },
    [chooseMember, closePicker, moveActive, options, safeActiveIndex],
  );

  const submit = useCallback(async () => {
    if (submittingRef.current || sending) return;
    if (attachments.uploading) {
      setError('附件还在上传，请等待上传完成后再发送。');
      return;
    }
    if (attachments.hasFailed) {
      setError('有附件上传失败，请重试或移除后再发送。');
      return;
    }
    const invokeError = validateInvokeTargets(payloadTargets);
    if (invokeError !== null) {
      setError(invokeError);
      return;
    }
    if (body.trim().length === 0 && attachments.readyPayload.length === 0) return;

    const key = canonicalSendKey({
      body,
      bodyFormat,
      replyToMessageId: replyTo?.id ?? null,
      targets: payloadTargets,
      attachments: attachments.readyPayload,
    });
    const nextIdentity = ensureSendIdentity(identity, key);
    setIdentity(nextIdentity);
    setError(null);
    submittingRef.current = true;

    try {
      await onSend({
        identity: nextIdentity,
        body,
        bodyFormat,
        replyToMessageId: replyTo?.id ?? null,
        targets: payloadTargets,
        attachments: attachments.readyPayload,
      });
      setBody('');
      setTargets([]);
      setPicker(null);
      setIdentity(null);
      setError(null);
      attachments.reset();
      clearComposerDraft(roomId);
      onCancelReply();
      requestAnimationFrame(() => textareaRef.current?.focus());
    } catch (sendError) {
      // Keep body/targets/attachments/identity so the retry is the same server
      // operation and does not orphan an uploaded version.
      setError(describeMessageError(sendError).message);
    } finally {
      submittingRef.current = false;
    }
  }, [
    attachments,
    body,
    bodyFormat,
    identity,
    onCancelReply,
    onSend,
    payloadTargets,
    replyTo,
    roomId,
    sending,
  ]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (picker !== null) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          moveActive(1);
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          moveActive(-1);
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          closePicker();
          return;
        }
        if (event.key === 'Enter') {
          const option = options[safeActiveIndex];
          if (option !== undefined) {
            event.preventDefault();
            chooseMember(option);
            return;
          }
          setPicker(null);
        }
      }

      if (event.key !== 'Enter') return;
      if (event.shiftKey) return;
      if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;

      const endedAt = compositionEndedAtRef.current;
      if (endedAt !== null && Date.now() - endedAt < 50) {
        // Safari and some IMEs emit a final Enter right after compositionend.
        event.preventDefault();
        return;
      }

      event.preventDefault();
      void submit();
    },
    [chooseMember, closePicker, moveActive, options, picker, safeActiveIndex, submit],
  );

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const handleCompositionEnd = useCallback(() => {
    composingRef.current = false;
    compositionEndedAtRef.current = Date.now();
  }, []);

  return {
    body,
    bodyFormat,
    targets,
    picker,
    options,
    activeIndex: safeActiveIndex,
    invokeCount,
    canSend,
    charCount,
    error,
    textareaRef,
    handleBodyChange,
    handleKeyDown,
    handleCompositionStart,
    handleCompositionEnd,
    handlePickerKeyDown,
    setActiveIndex,
    setBodyFormat,
    setPickerQuery,
    openPicker,
    closePicker,
    chooseMember,
    toggleTarget,
    removeTarget,
    submit,
    attachments,
    clearError: () => {
      setError(null);
    },
  };
}
