import { useEffect, useState } from 'react';
import { formatFullTime, truncate } from './format.ts';
import type { MessageSearchState } from './useMessageSearch.ts';

interface MessageSearchProps {
  readonly open: boolean;
  readonly state: MessageSearchState;
  readonly onSearch: (query: string) => void;
  readonly onJump: (messageId: string) => void;
  readonly onClose: () => void;
}

export function MessageSearch({
  open,
  state,
  onSearch,
  onJump,
  onClose,
}: MessageSearchProps) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  if (!open) return null;

  const busy = state.kind === 'busy';
  return (
    <div className="message-search" role="search" data-testid="message-search">
      <form
        className="message-search-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch(query);
        }}
      >
        <input
          className="message-search-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索消息正文（会按需加载更早消息）"
          aria-label="搜索消息正文"
          maxLength={200}
          data-testid="message-search-input"
        />
        <button type="submit" className="secondary small" disabled={busy}>
          {busy ? '搜索中…' : '搜索'}
        </button>
        <button
          type="button"
          className="ghost small"
          onClick={onClose}
          aria-label="关闭消息搜索"
        >
          关闭
        </button>
      </form>
      {state.kind === 'idle' ? null : (
        <div className="message-search-results" data-testid="message-search-results">
          {busy ? (
            <p className="message-search-note">正在扫描消息历史…</p>
          ) : null}
          {state.kind === 'error' ? (
            <p className="inline-error" role="alert">
              {state.message}
            </p>
          ) : null}
          {state.kind === 'done' ? (
            <>
              <p className="message-search-note">
                {state.matches.length === 0
                  ? `没有匹配消息（已扫描 ${String(state.scanned)} 条${
                      state.reachedStart ? '，已到历史起点' : ''
                    }）`
                  : `找到 ${String(state.matches.length)} 条（扫描 ${String(
                      state.scanned,
                    )} 条${state.reachedStart ? '，已到历史起点' : ''}）`}
              </p>
              {state.matches.length === 0 ? null : (
                <ul className="message-search-list">
                  {state.matches.map((message) => (
                    <li key={message.id}>
                      <button
                        type="button"
                        className="message-search-hit"
                        onClick={() => onJump(message.id)}
                        data-testid={`message-search-hit-${message.id}`}
                      >
                        <span className="message-search-hit-head">
                          <strong>{message.senderDisplayName}</strong>
                          <span className="contact-meta">
                            {formatFullTime(message.createdAt)}
                          </span>
                          <span className="contact-meta">
                            seq {message.roomSeq}
                          </span>
                        </span>
                        <span className="message-search-hit-body">
                          {truncate(message.body, 140)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
