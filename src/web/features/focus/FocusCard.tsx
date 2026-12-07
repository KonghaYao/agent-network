/**
 * 看板卡片：卡体打开详情；来源跳转只在详情里提供。
 *
 * 卡面只使用列表契约已有的字段；来源会话名与发送人属于详情证据，避免为
 * 每张卡额外拉取详情。restricted 卡不展示被遮蔽的标题、下一步或摘要。
 */

import type { FocusColumnKey, FocusItem } from './focus-types';
import { FOCUS_TODO_STATE_META, focusCardTodos, focusTimeLabel } from './focus-types';

export function FocusCard({
  item,
  column,
  archived,
  busy,
  onOpen,
  onArchive,
  onComplete,
}: {
  item: FocusItem;
  column?: FocusColumnKey;
  archived?: boolean;
  busy?: boolean;
  onOpen: () => void;
  onArchive: () => void;
  onComplete?: () => void;
}) {
  const updated = focusTimeLabel(item.updated_at);
  const updatedAt = Number(item.updated_at);
  const updatedIso =
    Number.isFinite(updatedAt) && updatedAt > 0 ? new Date(updatedAt).toISOString() : undefined;
  const due = item.due_text ?? focusTimeLabel(item.due_at);
  const archivedClass = archived ? ' focus-card--archived' : '';
  const cardTodos = focusCardTodos(item.todos);
  const canComplete = !archived && !item.restricted && item.column_key !== 'done' && Boolean(onComplete);

  if (item.restricted) {
    return (
      <article
        className={`focus-card focus-card--restricted${archivedClass}`}
        data-focus-item={item.item_id}
      >
        <div className="focus-card-locked" data-column={column}>
          <p className="focus-card-locked-title">来源已失效</p>
          <p className="focus-card-locked-hint">这张卡的内容当前不可见。</p>
        </div>
        <footer className="focus-card-foot">
          {!archived ? (
            <button
              type="button"
              className="focus-card-action"
              disabled={busy}
              onClick={onArchive}
            >
              归档
            </button>
          ) : (
            <span className="focus-card-archived">已归档</span>
          )}
        </footer>
      </article>
    );
  }

  return (
    <article
      className={`focus-card${archivedClass}`}
      data-focus-item={item.item_id}
      data-column={column ?? item.column_key}
    >
      <button
        type="button"
        className="focus-card-body"
        aria-label={`查看事项：${item.title || '未命名事项'}`}
        onClick={onOpen}
      >
        <span className="focus-card-title">{item.title || '未命名事项'}</span>
        {item.next_step ? (
          <span className="focus-card-next">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M5 12h13m-5-5 5 5-5 5" />
            </svg>
            <span>{item.next_step}</span>
          </span>
        ) : null}
        <span className="focus-todos" aria-label="待办清单">
          {cardTodos.visible.map((todo) => (
            <span key={todo.id} className="focus-todo" data-state={todo.state}>
              <span
                className="focus-todo-state"
                role="img"
                aria-label={FOCUS_TODO_STATE_META[todo.state].label}
              >
                {FOCUS_TODO_STATE_META[todo.state].emoji}
              </span>
              <span>{todo.text}</span>
            </span>
          ))}
          {cardTodos.hidden > 0 ? <span className="focus-todo-more">+{cardTodos.hidden}</span> : null}
        </span>
        <span className="focus-card-meta">
          <span className="focus-card-meta-progress" aria-label={`进度 ${item.progress}%`}>
            {item.todos.filter((todo) => todo.state === 'done').length}/{item.todos.length} · {item.progress}%
          </span>
          {item.waiting_on ? (
            <span className="focus-card-meta-wait">等 {item.waiting_on}</span>
          ) : null}
          {due ? <span className="focus-card-meta-due">{due}</span> : null}
          <span className="focus-card-meta-sources">{item.source_count} 条来源</span>
          {updated ? <time dateTime={updatedIso}>{updated}</time> : null}
        </span>
      </button>
      {archived ? (
        <footer className="focus-card-foot">
          <span className="focus-card-archived">已归档</span>
        </footer>
      ) : canComplete && onComplete ? (
        <footer className="focus-card-foot">
          <button
            type="button"
            className="focus-card-action focus-card-action--complete"
            aria-label={`标记完成：${item.title || '未命名事项'}`}
            disabled={busy}
            onClick={onComplete}
          >
            完成
          </button>
        </footer>
      ) : null}
    </article>
  );
}
