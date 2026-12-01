/**
 * 事项详情里的快速询问：选一条可读来源，向原会话发送并 @ 来源发送人。
 *
 * 来源只来自 `readable && room_id && message_id` 的证据；发送人通过
 * `network_message_context` 读取，读取失败就禁用发送，避免猜错对象。
 */

import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

import { callTool, type McpError } from '../../lib/mcp-client';
import { newRequestId } from '../../lib/request-id';
import type { FocusEvidence } from './focus-types';
import {
  composeFocusAskBody,
  focusAskBodyTooLong,
  focusAskSendArgs,
  focusAskSources,
  focusAskTarget,
  type FocusAskContextItem,
} from './focus-quick-ask';

interface ContextView {
  items: FocusAskContextItem[];
}

interface AskNotice {
  text: string;
  error: boolean;
}

function optionLabel(source: { roomLabel: string; excerpt: string }): string {
  const text = source.excerpt.replace(/\s+/gu, ' ').trim();
  return `${source.roomLabel} · ${text ? (text.length > 36 ? `${text.slice(0, 36)}…` : text) : '来源消息'}`;
}

export function FocusQuickAsk({
  token,
  evidence,
  roomName,
}: {
  token: string;
  evidence: readonly FocusEvidence[];
  roomName: (roomId: string | undefined) => string;
}) {
  const sources = useMemo(() => focusAskSources(evidence, roomName), [evidence, roomName]);
  const [selectedId, setSelectedId] = useState<string | null>(
    () => sources[0]?.evidenceId ?? null,
  );
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<AskNotice | null>(null);
  const [sending, setSending] = useState(false);

  // 详情刷新后来源可能消失：回退到最新可读来源，不保留失效的定位。
  useEffect(() => {
    if (selectedId && sources.some((source) => source.evidenceId === selectedId)) return;
    setSelectedId(sources[0]?.evidenceId ?? null);
  }, [selectedId, sources]);

  const source = sources.find((entry) => entry.evidenceId === selectedId) ?? null;
  const context = useQuery({
    queryKey: ['focus', 'evidence-context', source?.evidenceId ?? 'none'],
    enabled: Boolean(token && source),
    staleTime: 300_000,
    queryFn: ({ signal }) =>
      callTool<ContextView>(
        'network_message_context',
        {
          room_id: source?.roomId ?? '',
          message_id: source?.messageId ?? '',
          before: 0,
          after: 0,
        },
        { token, signal },
      ),
  });

  const target = source ? focusAskTarget(context.data?.items ?? [], source.messageId) : null;
  const composed = target ? composeFocusAskBody(draft, target.senderName) : '';
  const tooLong = Boolean(composed) && focusAskBodyTooLong(composed);
  const contextLoading = Boolean(source) && context.isLoading;
  const contextError = Boolean(source) && context.isError;
  const targetMissing = Boolean(source) && context.isSuccess && !target;

  let statusText = '';
  let statusError = false;
  if (sending) {
    statusText = '正在发送…';
  } else if (tooLong) {
    statusText = '消息过长，请缩短后再发送';
    statusError = true;
  } else if (notice) {
    statusText = notice.text;
    statusError = notice.error;
  } else if (contextLoading) {
    statusText = '正在读取来源发送人…';
  } else if (contextError) {
    statusText = '暂时无法读取来源发送人，请稍后重试';
    statusError = true;
  } else if (targetMissing) {
    statusText = '暂时无法识别来源发送人';
    statusError = true;
  }

  const chooseSource = (evidenceId: string) => {
    setSelectedId(evidenceId);
    setNotice(null);
  };

  const send = async () => {
    if (!source || !target || sending) return;
    const body = composeFocusAskBody(draft, target.senderName);
    if (!body) return;
    if (focusAskBodyTooLong(body)) {
      setNotice({ text: '消息过长，请缩短后再发送', error: true });
      return;
    }
    setSending(true);
    setNotice(null);
    try {
      await callTool(
        'network_message_send',
        {
          request_id: newRequestId('web_focus_ask'),
          client_message_id: newRequestId('web_focus_ask_client'),
          room_id: source.roomId,
          body,
          ...focusAskSendArgs(target),
        },
        { token },
      );
      setDraft('');
      setNotice({ text: `已发送到 ${source.roomLabel}`, error: false });
    } catch (error) {
      setNotice({
        text: (error as McpError).message || '发送失败，请重试',
        error: true,
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="focus-quick-ask" aria-label="快速询问">
      <h4>快速询问</h4>
      {sources.length === 0 ? (
        <p className="focus-quick-ask-empty">暂无可读来源</p>
      ) : (
        <>
          {sources.length > 1 ? (
            <label className="focus-quick-ask-picker">
              <span>来源</span>
              <select
                aria-label="询问来源"
                value={selectedId ?? ''}
                disabled={sending}
                onChange={(event) => chooseSource(event.target.value)}
              >
                {sources.map((entry) => (
                  <option key={entry.evidenceId} value={entry.evidenceId}>
                    {optionLabel(entry)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {source ? (
            <p className="focus-quick-ask-source">
              <span className="focus-quick-ask-room">{source.roomLabel}</span>
              {target ? (
                <span className="focus-quick-ask-sender">将 @{target.senderName}</span>
              ) : null}
              {source.excerpt ? (
                <span className="focus-quick-ask-excerpt">{source.excerpt}</span>
              ) : null}
            </p>
          ) : null}
          <textarea
            className="focus-quick-ask-input"
            aria-label="询问内容"
            rows={2}
            placeholder={target ? `问 ${target.senderName}…` : '写下要问的话…'}
            value={draft}
            disabled={sending}
            onChange={(event) => {
              setDraft(event.target.value);
              if (notice) setNotice(null);
            }}
          />
          <div className="focus-quick-ask-actions">
            <p
              className={`focus-quick-ask-status${statusError ? ' is-error' : ''}`}
              role="status"
            >
              {statusText}
            </p>
            <button
              type="button"
              className="focus-quick-ask-submit"
              disabled={sending || !target || tooLong || draft.trim().length === 0}
              onClick={() => void send()}
            >
              {sending ? '发送中…' : '发送'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
