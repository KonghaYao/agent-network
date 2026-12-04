import { useId, useState } from 'react';
import type { RoomBoardResult } from '../../../contracts/room-board';
import { Button } from '../../app/lenso-controls';
import type { useRoomBoard } from '../../hooks/useRoomBoard';
import { FOCUS_TODO_STATE_META } from '../focus/focus-types';

const columns = { needs_me: '待处理', tracking: '进行中', done: '已完成' } as const;

type BoardItem = RoomBoardResult['items'][number];
type BoardColumn = keyof typeof columns;

/** 卡片只折叠展示层：done 默认收起，进度仍按全部 todo 计算。 */
function RoomBoardCard({ item, column }: { item: BoardItem; column: BoardColumn }) {
  const [showDone, setShowDone] = useState(false);
  const doneId = useId();
  const doneTodos = item.todos.filter((todo) => todo.state === 'done');
  const activeTodos = item.todos.filter((todo) => todo.state !== 'done');
  const renderTodo = (todo: BoardItem['todos'][number]) => (
    <div key={todo.id} className="focus-todo" data-state={todo.state}>
      <span role="img" aria-label={FOCUS_TODO_STATE_META[todo.state].label}>{FOCUS_TODO_STATE_META[todo.state].emoji}</span>
      <span>{todo.text}</span>
    </div>
  );

  return <article className="focus-card board-card" data-column={column}>
    <header className="board-card-head">
      <h4>{item.title}</h4>
      {item.summary ? <p className="board-card-desc">{item.summary}</p> : null}
    </header>
    <div className="focus-todos board-card-todos" aria-label="待办清单">
      {activeTodos.map(renderTodo)}
      {doneTodos.length ? <div className="board-card-done" id={doneId} hidden={!showDone}>
        {doneTodos.map(renderTodo)}
      </div> : null}
    </div>
    {doneTodos.length ? <button
      type="button"
      className="board-card-done-toggle"
      aria-expanded={showDone}
      aria-controls={doneId}
      onClick={() => setShowDone((expanded) => !expanded)}
    ><span className="board-card-done-caret" aria-hidden="true">{showDone ? '▾' : '▸'}</span>
      已完成 {doneTodos.length}</button> : null}
    <progress max={100} value={item.progress} aria-label={`进度 ${item.progress}%`} />
    <small className="board-card-progress-label">{doneTodos.length}/{item.todos.length} · {item.progress}%</small>
    {item.next_step ? <p className="board-card-next">下一步：{item.next_step}</p> : null}
    {item.waiting_on ? <p className="board-card-wait">等待：{item.waiting_on}</p> : null}
    {item.due_text || item.due_at ? <p className="board-card-due">{item.due_text ?? new Date(item.due_at!).toLocaleString()}</p> : null}
  </article>;
}

/** 群卡片只有展示，不挂接个人 Focus 的归档、问答或改列动作。 */
export function RoomBoardPane({ open, onClose, board }: {
  open: boolean;
  onClose: () => void;
  board: ReturnType<typeof useRoomBoard>;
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
        (Object.entries(columns) as [BoardColumn, string][]).map(([key, title]) => <section key={key} aria-label={title}>
          <h3>{title}</h3>
          {board.data.items.filter((item) => item.column_key === key).map((item) =>
            <RoomBoardCard key={item.item_id} item={item} column={key} />)}
        </section>)}
    </div>
  </aside>;
}
