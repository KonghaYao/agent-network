import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import type {
  NetworkMessage,
  NetworkRoomMember,
  SendMessageInput,
} from '../lib/network-api.ts';
import { kindLabel, truncate } from './format.ts';

type ComposerSendInput = Omit<SendMessageInput, 'senderMembershipGeneration'>;

interface TargetChoice {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly mention: boolean;
  readonly invoke: boolean;
}

interface ComposerProps {
  readonly roomLabel: string;
  readonly members: readonly NetworkRoomMember[];
  readonly selfUserId: string;
  readonly replyTo: NetworkMessage | null;
  readonly sending: boolean;
  readonly error: string | null;
  readonly onCancelReply: () => void;
  readonly onSend: (input: ComposerSendInput) => Promise<void>;
  readonly onClearError: () => void;
}

export function Composer({
  roomLabel,
  members,
  selfUserId,
  replyTo,
  sending,
  error,
  onCancelReply,
  onSend,
  onClearError,
}: ComposerProps) {
  const [body, setBody] = useState('');
  const [bodyFormat, setBodyFormat] = useState<'markdown' | 'text'>('markdown');
  const [targets, setTargets] = useState<readonly TargetChoice[]>([]);
  const [picker, setPicker] = useState<'mention' | 'invoke' | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);
  const idsRef = useRef<{ key: string; requestId: string; clientMessageId: string } | null>(
    null,
  );

  const candidates = members.filter((member) => member.userId !== selfUserId);
  const invokeTargets = targets.filter((target) => target.invoke);
  const mentionTargets = targets.filter((target) => target.mention);
  const canSend = body.trim().length > 0 && !sending;

  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (element === null) return;
    element.style.height = 'auto';
    element.style.height = `${String(Math.min(element.scrollHeight, 180))}px`;
  }, [body]);

  useEffect(() => {
    if (picker === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPicker(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [picker]);

  const toggleTarget = (
    member: NetworkRoomMember,
    mode: 'mention' | 'invoke',
  ) => {
    const existing = targets.find((target) => target.userId === member.userId);
    const addingMention = mode === 'mention' && existing?.mention !== true;
    setTargets((current) => {
      const currentTarget = current.find(
        (target) => target.userId === member.userId,
      );
      if (currentTarget === undefined) {
        return [
          ...current,
          {
            userId: member.userId,
            displayName: member.displayName,
            kind: member.kind,
            mention: mode === 'mention',
            invoke: mode === 'invoke',
          },
        ];
      }
      const next = {
        ...currentTarget,
        mention: mode === 'mention' ? !currentTarget.mention : currentTarget.mention,
        invoke: mode === 'invoke' ? !currentTarget.invoke : currentTarget.invoke,
      };
      if (!next.mention && !next.invoke) {
        return current.filter((target) => target.userId !== member.userId);
      }
      return current.map((target) =>
        target.userId === member.userId ? next : target,
      );
    });
    if (addingMention) {
      insertMention(member.displayName);
    }
    onClearError();
  };

  const insertMention = (displayName: string) => {
    const element = textareaRef.current;
    if (element === null) {
      setBody((current) =>
        `${current}${current === '' || /\s$/.test(current) ? '' : ' '}@${displayName} `,
      );
      return;
    }
    const start = element.selectionStart ?? body.length;
    const end = element.selectionEnd ?? body.length;
    const before = body.slice(0, start);
    const prefix = before === '' || /\s$/.test(before) ? '' : ' ';
    const token = `${prefix}@${displayName} `;
    const next = `${before}${token}${body.slice(end)}`;
    setBody(next);
    requestAnimationFrame(() => {
      const caret = start + token.length;
      element.focus();
      element.setSelectionRange(caret, caret);
    });
  };

  const removeTarget = (userId: string) => {
    setTargets((current) => current.filter((target) => target.userId !== userId));
    onClearError();
  };

  const submit = async () => {
    if (!canSend) return;
    onClearError();
    const payloadTargets = targets.map((target) => ({
      userId: target.userId,
      ...(target.mention ? { mention: true } : {}),
      ...(target.invoke ? { invoke: true } : {}),
    }));
    const key = JSON.stringify({
      body,
      bodyFormat,
      replyToMessageId: replyTo?.id ?? null,
      targets: payloadTargets,
    });
    if (idsRef.current === null || idsRef.current.key !== key) {
      idsRef.current = {
        key,
        requestId: crypto.randomUUID(),
        clientMessageId: crypto.randomUUID(),
      };
    }
    const ids = idsRef.current;

    try {
      await onSend({
        requestId: ids.requestId,
        clientMessageId: ids.clientMessageId,
        body,
        bodyFormat,
        replyToMessageId: replyTo?.id ?? null,
        targets: payloadTargets,
      });
      setBody('');
      setTargets([]);
      onCancelReply();
      idsRef.current = null;
      requestAnimationFrame(() => textareaRef.current?.focus());
    } catch {
      // The parent renders the error; keeping body/targets and the same ids
      // makes an explicit retry idempotent instead of creating a duplicate.
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit();
  };

  return (
    <div className="composer-wrap">
      {error === null ? null : (
        <div className="composer-error" role="alert">
          <span>{error}</span>
          <button type="button" className="ghost small" onClick={() => void submit()}>
            重试发送
          </button>
        </div>
      )}

      {replyTo === null ? null : (
        <div className="reply-bar">
          <div>
            <span className="reply-bar-label">回复 {replyTo.senderDisplayName}</span>
            <span className="reply-bar-text">{truncate(replyTo.body, 100)}</span>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onCancelReply}
            aria-label="取消回复"
          >
            ×
          </button>
        </div>
      )}

      {targets.length > 0 ? (
        <div className="target-chips" aria-label="已选择的提醒与派活目标">
          {mentionTargets.map((target) => (
            <span className="target-chip mention" key={`mention-${target.userId}`}>
              提醒 @{target.displayName}
              <button
                type="button"
                onClick={() => removeTarget(target.userId)}
                aria-label={`移除提醒 ${target.displayName}`}
              >
                ×
              </button>
            </span>
          ))}
          {invokeTargets.map((target) => (
            <span className="target-chip invoke" key={`invoke-${target.userId}`}>
              派活 {target.displayName}
              <button
                type="button"
                onClick={() => removeTarget(target.userId)}
                aria-label={`移除派活 ${target.displayName}`}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <form className="composer" onSubmit={onSubmit}>
        <div className="composer-tools">
          <button
            type="button"
            className="tool-button"
            onClick={() => setPicker('mention')}
            disabled={sending || candidates.length === 0}
            aria-haspopup="dialog"
          >
            @ 提醒
          </button>
          <button
            type="button"
            className="tool-button invoke"
            onClick={() => setPicker('invoke')}
            disabled={sending || candidates.length === 0}
            aria-haspopup="dialog"
          >
            ⚡ 请求处理
          </button>
          <label className="format-toggle">
            <span className="sr-only">消息格式</span>
            <select
              value={bodyFormat}
              onChange={(event) => {
                setBodyFormat(event.target.value === 'text' ? 'text' : 'markdown');
                onClearError();
              }}
              disabled={sending}
            >
              <option value="markdown">Markdown</option>
              <option value="text">纯文本</option>
            </select>
          </label>
          <span className="char-count">
            {body.length > 0 ? `${String(body.length)}/20000` : ''}
          </span>
        </div>

        <div className="composer-input-row">
          <label className="sr-only" htmlFor="message-body">
            消息正文
          </label>
          <textarea
            id="message-body"
            ref={textareaRef}
            value={body}
            rows={1}
            maxLength={20000}
            placeholder="输入消息，Enter 发送，Shift+Enter 换行"
            disabled={sending}
            onChange={(event) => {
              setBody(event.target.value);
              onClearError();
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey) return;
              if (
                composingRef.current ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229
              ) {
                return;
              }
              event.preventDefault();
              void submit();
            }}
          />
          <button
            type="submit"
            className={`send-button ${invokeTargets.length > 0 ? 'is-invoke' : ''}`}
            disabled={!canSend}
          >
            {sending ? '发送中…' : invokeTargets.length > 0 ? '发送并派活' : '发送'}
          </button>
        </div>

        <p className="send-target" data-testid="send-target">
          {targets.length === 0 ? (
            <>发送到 {roomLabel}，不会产生待办</>
          ) : (
            <>
              发送到 {roomLabel} ·{' '}
              {mentionTargets.length > 0
                ? `提醒 ${mentionTargets.map((target) => target.displayName).join('、')}`
                : ''}
              {mentionTargets.length > 0 && invokeTargets.length > 0 ? '；' : ''}
              {invokeTargets.length > 0
                ? `为 ${invokeTargets.map((target) => target.displayName).join('、')} 创建处理请求`
                : ''}
            </>
          )}
        </p>
      </form>

      {picker === null ? null : (
        <TargetPicker
          mode={picker}
          candidates={candidates}
          selected={targets}
          onToggle={(member) => toggleTarget(member, picker)}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
}

function TargetPicker({
  mode,
  candidates,
  selected,
  onToggle,
  onClose,
}: {
  readonly mode: 'mention' | 'invoke';
  readonly candidates: readonly NetworkRoomMember[];
  readonly selected: readonly TargetChoice[];
  readonly onToggle: (member: NetworkRoomMember) => void;
  readonly onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  return (
    <div className="picker-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="target-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="target-picker-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="picker-head">
          <div>
            <p className="eyebrow">{mode === 'mention' ? '仅提醒' : '显式派活'}</p>
            <h2 id="target-picker-title">
              {mode === 'mention' ? '提醒谁？' : '请求谁处理？'}
            </h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="关闭目标选择"
            ref={closeRef}
          >
            ×
          </button>
        </div>
        <p className="picker-hint">
          {mode === 'mention'
            ? '只发送提醒，不会创建待办；正文里的 @ 不会自动提醒。'
            : '仅你在这里明确选择的目标会收到处理请求，回复和引用不会自动派活。'}
        </p>
        <ul className="picker-list">
          {candidates.map((member) => {
            const choice = selected.find((target) => target.userId === member.userId);
            const active =
              mode === 'mention' ? choice?.mention === true : choice?.invoke === true;
            return (
              <li key={member.userId}>
                <button
                  type="button"
                  className={`picker-item ${active ? 'is-active' : ''}`}
                  onClick={() => onToggle(member)}
                  aria-pressed={active}
                >
                  <span className={`picker-avatar kind-${member.kind}`}>
                    {[...member.displayName][0] ?? '?'}
                  </span>
                  <span className="picker-name">{member.displayName}</span>
                  <span className={`kind-chip kind-${member.kind}`}>
                    {kindLabel(member.kind)}
                  </span>
                  <span className="picker-check" aria-hidden="true">
                    {active ? '✓' : '+'}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="dialog-actions">
          <button type="button" className="primary" onClick={onClose}>
            完成
          </button>
        </div>
      </section>
    </div>
  );
}
