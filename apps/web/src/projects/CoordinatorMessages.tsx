import { EmptyBlock, InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import { formatRunTime } from '../lib/coordinator-rules.ts';
import type { NetworkMessage } from '../lib/network-api.ts';
import { SafeBody } from '../messages/SafeBody.tsx';

export type CoordinatorMessagesState = 'idle' | 'loading' | 'ready' | 'error';

export function CoordinatorMessages({
  messages,
  state,
  error,
  currentUserId,
  currentUserName,
  onRetry,
}: {
  readonly messages: readonly NetworkMessage[];
  readonly state: CoordinatorMessagesState;
  readonly error: string | null;
  readonly currentUserId: string;
  readonly currentUserName: string;
  readonly onRetry: () => void;
}) {
  return (
    <div className="coordinator-messages" role="log" aria-live="polite">
      {state === 'loading' ? (
        <LoadingBlock compact label="正在读取私聊消息…" />
      ) : state === 'error' ? (
        <InlineNotice tone="error" role="alert">
          {error}
          <button className="link-button" type="button" onClick={onRetry}>
            重试
          </button>
        </InlineNotice>
      ) : messages.length === 0 ? (
        <EmptyBlock
          icon="◇"
          title="还没有对话"
          description="发送一条请求，Coordinator 会在同一个私聊中回复。结果引用会显示在右侧运行卡中。"
        />
      ) : (
        messages.map((message) => {
          const own = message.senderUserId === currentUserId;
          return (
            <article
              key={message.id}
              className={`coordinator-message ${own ? 'is-own' : 'is-peer'}`}
              data-message-id={message.id}
            >
              <span className="coordinator-message-avatar" aria-hidden="true">
                {[...(own ? currentUserName : message.senderDisplayName)][0] ?? (own ? '我' : 'C')}
              </span>
              <div className="coordinator-message-body">
                <p className="coordinator-message-meta">
                  <strong>{own ? currentUserName : message.senderDisplayName}</strong>
                  <time dateTime={message.createdAt}>{formatRunTime(message.createdAt)}</time>
                </p>
                <div className="coordinator-bubble">
                  <SafeBody body={message.body} format={message.bodyFormat} />
                </div>
              </div>
            </article>
          );
        })
      )}
    </div>
  );
}
