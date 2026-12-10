import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import type { PersonKind, RoomKind } from '@/lib/api/types';
import type { ChatMessage, MentionSuggestion, MessageBodyFormat, RoomMember } from '../api/types';
import { appendLegacyGroupAutoMention } from '../lib/auto-mention';
import {
  canonicalSendKey,
  clearComposerDraft,
  countInvokeTargets,
  emptyComposerDraft,
  ensureSendIdentity,
  INVOKE_TARGETS_MAX,
  mergeAutoInvokeTarget,
  mergeReplyAgentTarget,
  pruneBodyTargets,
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
import { appendMention, bodyHasMention } from '../lib/reply-target';
import {
  removeTaskReference,
  taskReferenceText,
  type AppliedTaskReference,
  type TaskReference,
} from '../lib/task-reference';
import { useAttachmentUpload } from './use-attachment-upload';

export type PickerMode = 'mention' | 'invoke';

export interface ComposerReedit {
  readonly body: string;
  /**
   * Monotonic trigger. The same body can be re-applied after the user clears
   * the composer, but an unchanged request must not overwrite typing.
   */
  readonly nonce: number;
}

export interface PickableMember {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  /** Set only on the "常 @ 的人" section, never on plain member rows. */
  readonly suggested?: boolean;
  readonly mentionCount?: number;
  readonly lastMentionedAt?: string | null;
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
  readonly roomKind?: RoomKind;
  readonly roomMembers?: readonly RoomMember[];
  readonly loadedMessages?: readonly ChatMessage[];
  readonly currentUserKind?: PersonKind;
  readonly members: readonly PickableMember[];
  readonly currentUserId: string;
  /** Current viewer's @ frequency in this room; empty hides the section. */
  readonly mentionSuggestions?: readonly MentionSuggestion[];
  /** Peer Agent of a direct room; messages to it always dispatch work. */
  readonly autoInvokeAgent?: PickableMember | null;
  readonly initialInvokeAgents?: readonly PickableMember[];
  readonly replyTo: ReplyTarget | null;
  /** Restore a locally cached sent body into the composer (recall re-edit). */
  readonly reedit?: ComposerReedit | null;
  readonly taskReference?: TaskReference | null;
  readonly onConsumeTaskReference?: () => void;
  readonly sending: boolean;
  readonly onCancelReply: () => void;
  readonly onSend: (outgoing: OutgoingMessage) => Promise<void>;
}

/**
 * Restored drafts may outlive a member removal or a role change. Keep known
 * members, refresh display names/kinds, and never restore an invoke flag for a
 * human target.
 */
function reconcileDraftTargets(
  targets: readonly ComposerTarget[],
  members: readonly PickableMember[],
  currentUserId: string,
): ComposerTarget[] {
  const byId = new Map(members.map((member) => [member.userId, member]));
  const result: ComposerTarget[] = [];
  for (const target of targets) {
    if (target.userId === currentUserId) continue;
    const member = byId.get(target.userId);
    if (member === undefined) continue;
    result.push({
      ...target,
      displayName: member.displayName,
      kind: member.kind,
      invoke: member.kind === 'agent' ? target.invoke : false,
    });
  }
  return result;
}

const PICKER_SUGGESTION_MAX = 5;

function matchesQuery(member: PickableMember, mode: PickerMode | null, query: string): boolean {
  if (mode === 'invoke' && member.kind !== 'agent') return false;
  if (query.length === 0) return true;
  return member.displayName.toLocaleLowerCase('zh-CN').includes(query);
}

/**
 * Merged picker order: "常 @ 的人" first (at most five), then every other
 * member. The same array drives rendering and ArrowUp/ArrowDown/Enter, so the
 * active index always points at the row a screen reader sees.
 */
function buildPickerOptions(
  members: readonly PickableMember[],
  currentUserId: string,
  mode: PickerMode | null,
  rawQuery: string,
  mentionSuggestions: readonly MentionSuggestion[],
): PickableMember[] {
  const query = rawQuery.trim().toLocaleLowerCase('zh-CN');
  const eligible = members
    .filter((member) => member.userId !== currentUserId)
    .filter((member) => matchesQuery(member, mode, query));
  if (mode !== 'mention' || mentionSuggestions.length === 0) return eligible;

  const eligibleById = new Map(eligible.map((member) => [member.userId, member]));
  const suggested: PickableMember[] = [];
  const seen = new Set<string>();
  for (const suggestion of mentionSuggestions) {
    if (suggested.length >= PICKER_SUGGESTION_MAX) break;
    const member = eligibleById.get(suggestion.userId);
    if (member === undefined || seen.has(member.userId)) continue;
    seen.add(member.userId);
    suggested.push({
      ...member,
      suggested: true,
      mentionCount: suggestion.count,
      lastMentionedAt: suggestion.lastMentionedAt,
    });
  }
  return [...suggested, ...eligible.filter((member) => !seen.has(member.userId))];
}

export function useComposer({
  roomId,
  roomKind,
  roomMembers = [],
  loadedMessages = [],
  currentUserKind,
  members,
  currentUserId,
  mentionSuggestions = [],
  autoInvokeAgent = null,
  initialInvokeAgents = [],
  replyTo,
  reedit = null,
  taskReference = null,
  onConsumeTaskReference,
  sending,
  onCancelReply,
  onSend,
}: UseComposerOptions) {
  const initial = useMemo(() => {
    const draft = readComposerDraft(currentUserId, roomId) ?? emptyComposerDraft();
    if (draft.targets.length > 0 || initialInvokeAgents.length === 0) return draft;
    return {
      ...draft,
      targets: initialInvokeAgents.map((agent) => ({
        userId: agent.userId,
        displayName: agent.displayName,
        kind: 'agent' as const,
        mention: false,
        invoke: true,
      })),
    };
  }, [currentUserId, initialInvokeAgents, roomId]);
  const initialTargets = useMemo(
    () => reconcileDraftTargets(initial.targets, members, currentUserId),
    [currentUserId, initial.targets, members],
  );
  const [body, setBody] = useState(initial.body);
  const [bodyFormat, setBodyFormatState] = useState<MessageBodyFormat>(initial.bodyFormat);
  const [targets, setTargets] = useState<readonly ComposerTarget[]>(initialTargets);
  const [identity, setIdentity] = useState<SendIdentity | null>(initial.identity);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<AppliedTaskReference | null>(null);
  const referenceRef = useRef<AppliedTaskReference | null>(null);
  const handledReferenceRef = useRef<TaskReference | null>(null);
  const attachments = useAttachmentUpload({ roomId });

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);
  const compositionEndedAtRef = useRef<number | null>(null);
  const submittingRef = useRef(false);
  const legacyAutoMentionRef = useRef<{ readonly body: string; readonly sendBody: string } | null>(
    null,
  );
  const handledReplyRef = useRef<ReplyTarget | null>(null);
  const handledReeditRef = useRef<number | null>(null);

  /**
   * Recall re-edit: only the tombstone row that actually owns a local body
   * cache can request this. The nonce keeps later manual edits intact.
   */
  useEffect(() => {
    if (reedit === null || handledReeditRef.current === reedit.nonce) return;
    handledReeditRef.current = reedit.nonce;
    // One local UI event, bounded by the nonce check above.
    setBody(reedit.body);
    setReference(null);
    referenceRef.current = null;
    setTargets((current) => pruneBodyTargets(current, reedit.body));
    setPicker(null);
    setError(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [reedit]);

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
    if (taskReference === null || handledReferenceRef.current === taskReference) return;
    handledReferenceRef.current = taskReference;
    if (referenceRef.current?.task.taskId !== taskReference.taskId) {
      const previous = removeTaskReference(body, targets, referenceRef.current);
      const text = taskReferenceText(taskReference);
      const member = members.find((item) => item.userId === taskReference.assigneeUserId);
      const insertion = `${previous.body.length === 0 || previous.body.endsWith('\n') ? '' : '\n'}${text}`;
      let nextBody = previous.body + insertion;
      let insertedMention: string | null = null;
      let addedMentionUserId: string | null = null;
      let nextTargets = previous.targets;
      if (member !== undefined) {
        if (!bodyHasMention(nextBody, member.displayName)) {
          insertedMention = `\n@${member.displayName} `;
          nextBody += insertedMention;
        }
        const existing = nextTargets.find((target) => target.userId === member.userId);
        addedMentionUserId = existing?.mention === true ? null : member.userId;
        // 任务引用只增加提醒；保留用户在引用前已明确选择的派活。
        nextTargets =
          existing === undefined
            ? [...nextTargets, { ...member, mention: true, invoke: false }]
            : nextTargets.map((target) =>
                target.userId === member.userId ? { ...target, mention: true } : target,
              );
      }
      const applied = {
        task: taskReference,
        text,
        insertion,
        insertedMention,
        addedMentionUserId,
        assigneeMissing: taskReference.assigneeUserId !== null && member === undefined,
      };
      referenceRef.current = applied;
      setReference(applied);
      setBody(nextBody);
      setTargets(nextTargets);
      setPicker(null);
      setError(null);
    }
    onConsumeTaskReference?.();
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [body, members, onConsumeTaskReference, targets, taskReference]);

  const cancelReference = useCallback(() => {
    const cleaned = removeTaskReference(body, targets, referenceRef.current);
    referenceRef.current = null;
    setReference(null);
    setBody(cleaned.body);
    setTargets(cleaned.targets);
  }, [body, targets]);

  useEffect(() => {
    // 临时引用不写入草稿；切换会话后仍保留原有正文、回复和手动目标。
    const draft = removeTaskReference(body, targets, reference);
    writeComposerDraft(currentUserId, roomId, { ...draft, bodyFormat, replyTo, identity });
  }, [body, bodyFormat, currentUserId, identity, reference, replyTo, roomId, targets]);

  const options = useMemo(
    () =>
      buildPickerOptions(
        members,
        currentUserId,
        picker?.mode ?? null,
        picker?.query ?? '',
        mentionSuggestions,
      ),
    [currentUserId, members, mentionSuggestions, picker?.mode, picker?.query],
  );

  const safeActiveIndex = options.length === 0 ? 0 : activeIndex % options.length;
  // Direct chats with an Agent dispatch work without an explicit `@` or the
  // "请求处理" button, matching V1. Explicit targets are never duplicated.
  // A mention target whose `@name` token was deleted is dropped here too, so a
  // restored draft cannot dispatch work the body no longer asks for.
  const payloadTargets = useMemo(
    () =>
      mergeAutoInvokeTarget(
        pruneBodyTargets(targets, body),
        reference === null ? autoInvokeAgent : null,
      ),
    [autoInvokeAgent, body, reference, targets],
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
      // V1 parity: deleting an `@name` token drops the selection it created.
      setTargets((current) => pruneBodyTargets(current, value));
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

    const shouldAutoMention =
      roomKind === 'group' &&
      currentUserKind === 'human' &&
      replyTo === null &&
      payloadTargets.length === 0 &&
      taskReference === null;
    const cachedAutoMention = legacyAutoMentionRef.current;
    const sendBody = shouldAutoMention
      ? cachedAutoMention?.body === body
        ? cachedAutoMention.sendBody
        : appendLegacyGroupAutoMention({
            body,
            members: roomMembers,
            messages: loadedMessages,
            currentUserId,
            hasAttachments: attachments.readyPayload.length > 0,
          })
      : body;
    if (shouldAutoMention && cachedAutoMention?.body !== body) {
      legacyAutoMentionRef.current = { body, sendBody };
    }
    const addedName =
      sendBody === body ? null : sendBody.slice(body.length).replace(/^\n@/u, '').trim();
    const addedMember =
      addedName === null
        ? undefined
        : roomMembers.find(
            (member) =>
              member.displayName === addedName &&
              roomMembers.filter((candidate) => candidate.displayName === addedName).length === 1,
          );
    const sendTargets =
      addedMember === undefined
        ? payloadTargets
        : [...payloadTargets, { ...addedMember, mention: true, invoke: false }];
    const key = canonicalSendKey({
      body: sendBody,
      bodyFormat,
      replyToMessageId: replyTo?.id ?? null,
      targets: sendTargets,
      attachments: attachments.readyPayload,
    });
    const nextIdentity = ensureSendIdentity(identity, key);
    setIdentity(nextIdentity);
    setError(null);
    submittingRef.current = true;

    try {
      await onSend({
        identity: nextIdentity,
        body: sendBody,
        bodyFormat,
        replyToMessageId: replyTo?.id ?? null,
        targets: sendTargets,
        attachments: attachments.readyPayload,
      });
      setBody('');
      legacyAutoMentionRef.current = null;
      setReference(null);
      referenceRef.current = null;
      setTargets([]);
      setPicker(null);
      setIdentity(null);
      setError(null);
      attachments.reset();
      clearComposerDraft(currentUserId, roomId);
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
    currentUserId,
    identity,
    onCancelReply,
    onSend,
    payloadTargets,
    replyTo,
    roomId,
    roomKind,
    roomMembers,
    loadedMessages,
    currentUserKind,
    taskReference,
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
    reference,
    cancelReference,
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
