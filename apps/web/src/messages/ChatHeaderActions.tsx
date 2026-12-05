interface ChatHeaderActionsProps {
  readonly connection: 'online' | 'reconnecting';
  readonly searchOpen: boolean;
  readonly isGroup: boolean;
  readonly onToggleSearch: () => void;
  readonly onSync: () => void;
  readonly onOpenGovernance: () => void;
  readonly onOpenInbox: () => void;
}

/**
 * Header controls shared by direct and group chats. Kept separate from
 * MessagesPage so the page stays under the file-size budget while the DOM
 * ids/classes and test ids remain stable.
 */
export function ChatHeaderActions({
  connection,
  searchOpen,
  isGroup,
  onToggleSearch,
  onSync,
  onOpenGovernance,
  onOpenInbox,
}: ChatHeaderActionsProps) {
  return (
    <div className="chat-head-actions">
      <span
        className={`connection-pill ${connection}`}
        data-testid="connection-status"
        aria-live="polite"
      >
        {connection === 'online' ? '已连接' : '连接中断，正在补读'}
      </span>
      <button
        type="button"
        className="inbox-button compact"
        onClick={onToggleSearch}
        aria-label="搜索消息"
        aria-pressed={searchOpen}
        title="搜索消息"
        data-testid="open-message-search"
      >
        ⌕
      </button>
      <button
        type="button"
        className="inbox-button compact"
        onClick={onSync}
        aria-label="加载新消息"
        title="加载新消息"
      >
        ↻
      </button>
      {isGroup ? (
        <button
          type="button"
          className="inbox-button compact"
          onClick={onOpenGovernance}
          aria-label="群管理"
          title="群管理"
          data-testid="open-group-governance"
        >
          ⚙
        </button>
      ) : null}
      <button
        type="button"
        className="inbox-button compact"
        onClick={onOpenInbox}
        aria-label="打开收件箱"
      >
        ◎
      </button>
    </div>
  );
}
