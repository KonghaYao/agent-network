import { Fragment, useId, useState } from 'react';
import type { RoomBoardItem, RoomBoardPerson, RoomBoardResult } from '../../../contracts/room-board';
import { Button } from '../../app/lenso-controls';
import type { useRoomBoard } from '../../hooks/useRoomBoard';
import { FOCUS_TODO_STATE_META } from '../focus/focus-types';

const columns = {
  needs_me: { label: '待处理', icon: '⚠' },
  tracking: { label: '进行中', icon: '◐' },
  done: { label: '已完成', icon: '✓' },
} as const;

type BoardItem = RoomBoardResult['items'][number];
type BoardColumn = keyof typeof columns;

/** 折叠行：状态 icon + 标题 + 进度；相关人员单行；每个 doing 项独立一行并完整显示。展开区显示 summary。空行按需隐藏。 */
function RoomBoardItem({ item, column, onQuotePerson }: {
  item: RoomBoardItem;
  column: BoardColumn;
  onQuotePerson: (person: RoomBoardPerson) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const bodyId = useId();
  const doneId = useId();
  const toggleExpanded = () => setExpanded((value) => !value);
  const doingTodos = item.todos.filter((todo) => todo.state === 'doing');
  const doneTodos = item.todos.filter((todo) => todo.state === 'done');
  const activeTodos = item.todos.filter((todo) => todo.state !== 'done');
  const due = item.due_text ?? (item.due_at ? new Date(item.due_at).toLocaleString() : null);
  const complete = item.progress >= 100;
  const meta = columns[column];
  const renderTodo = (todo: BoardItem['todos'][number]) => (
    <li key={todo.id} className="board-todo" data-state={todo.state}>
      <span className="board-todo-state" role="img" aria-label={FOCUS_TODO_STATE_META[todo.state].label}>
        {FOCUS_TODO_STATE_META[todo.state].emoji}
      </span>
      <span className="board-todo-text">{todo.text}</span>
    </li>
  );

  return <li className="board-item" data-column={column} data-progress-complete={complete ? '1' : undefined}>
    <div
      className="board-row"
      onClick={(event) => {
        // 整行鼠标点击保持原体验；按钮自己处理点击，避免一次点击切换两次。
        if ((event.target as Element).closest('button')) return;
        toggleExpanded();
      }}
    >
      <button
        type="button"
        className="board-row-toggle"
        aria-expanded={expanded}
        aria-controls={bodyId}
        aria-label={`${meta.label}：${item.title}，进度 ${item.progress}%`}
        onClick={toggleExpanded}
      >
        <span className="board-row-head">
          <span className="board-row-status" data-column={column} role="img" aria-label={meta.label}>{meta.icon}</span>
          <span className="board-row-title">{item.title}</span>
          <span className="board-row-progress">
            <span
              className="board-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={item.progress}
              aria-label={`进度 ${item.progress}%`}
            >
              <span className="board-progress-fill" style={{ width: `${Math.max(0, Math.min(100, item.progress))}%` }} />
            </span>
            <span className="board-row-percent">{item.progress}%</span>
          </span>
          <span className="board-row-caret" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        </span>
      </button>
      {item.people.length ? <span className="board-row-people">
        相关人员：{item.people.map((person, index) => <Fragment key={person.actor_id}>
          {index ? '、' : ''}
          {person.latest_source ? <button
            type="button"
            className="board-person"
            aria-label={`引用 ${person.name} 的最新来源消息`}
            onClick={(event) => {
              event.stopPropagation();
              onQuotePerson(person);
            }}
          >{person.name}</button> : person.name}
        </Fragment>)}
      </span> : null}
      {doingTodos.length ? <span className="board-row-doing">
        <span className="board-row-doing-icon" aria-hidden="true">🔄</span>
        <span className="board-row-doing-list">
          {doingTodos.map((todo) => <span key={todo.id} className="board-row-doing-item">{todo.text}</span>)}
        </span>
      </span> : null}
    </div>
    <div className="board-item-body" id={bodyId} hidden={!expanded}>
      {item.summary ? <p className="board-item-summary">{item.summary}</p> : null}
      {activeTodos.length ? <ul className="board-todos" aria-label="待办清单">
        {activeTodos.map(renderTodo)}
      </ul> : null}
      {doneTodos.length ? <>
        <button
          type="button"
          className="board-done-toggle"
          aria-expanded={showDone}
          aria-controls={doneId}
          onClick={() => setShowDone((value) => !value)}
        ><span className="board-done-caret" aria-hidden="true">{showDone ? '▾' : '▸'}</span>
          已完成 {doneTodos.length}</button>
        <ul className="board-todos" id={doneId} aria-label="已完成待办" hidden={!showDone}>
          {doneTodos.map(renderTodo)}
        </ul>
      </> : null}
      {item.next_step ? <p className="board-item-next">下一步：{item.next_step}</p> : null}
      {item.waiting_on ? <p className="board-item-meta">等待：{item.waiting_on}</p> : null}
      {due ? <p className="board-item-meta">{due}</p> : null}
    </div>
  </li>;
}

/** 群看板只有展示与引用，不挂接个人 Focus 的归档、问答或改列动作。 */
export function RoomBoardPane({ open, onClose, board, onQuotePerson }: {
  open: boolean;
  onClose: () => void;
  board: ReturnType<typeof useRoomBoard>;
  onQuotePerson: (person: RoomBoardPerson) => void;
}) {
  return <aside id="board-pane" className="board-pane" hidden={!open} aria-labelledby="board-title">
    <header className="board-toolbar">
      <h2 id="board-title">群看板</h2>
      <Button variant="borderless" size="sm" onClick={() => void board.refetch()} disabled={board.isFetching}>刷新</Button>
      <Button id="board-close" variant="borderless" size="sm" onClick={onClose} aria-label="关闭群看板">关闭</Button>
    </header>
    <div className="board-content">
      {board.isPending ? <p role="status">正在读取群看板…</p> : board.isError ?
        <div role="alert"><p>{board.error.message}</p><Button onClick={() => void board.refetch()}>重试</Button></div> :
        !board.data.room_board ? <p className="board-empty">群消息累计达到 10 条后开启群看板。</p> :
        !board.data.items.length ? <p className="board-empty">暂无事项，等待秘书整理。</p> :
        (Object.entries(columns) as [BoardColumn, (typeof columns)[BoardColumn]][]).map(([key, meta]) => {
          const items = board.data.items.filter((item) => item.column_key === key);
          return <section key={key} aria-label={meta.label}>
            <h3>{meta.label}</h3>
            {items.length ? <ul className="board-list">
              {items.map((item) => <RoomBoardItem key={item.item_id} item={item} column={key}
                onQuotePerson={onQuotePerson} />)}
            </ul> : null}
          </section>;
        })}
    </div>
  </aside>;
}
