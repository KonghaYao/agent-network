import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { RoomBoardItem, RoomBoardPerson, RoomBoardResult } from '../../../contracts/room-board';
import { Button } from '../../app/lenso-controls';
import type { useRoomBoard } from '../../hooks/useRoomBoard';
import { FOCUS_TODO_STATE_META } from '../focus/focus-types';

const columns = {
  needs_me: { label: '待处理', icon: '⚠' },
  tracking: { label: '进行中', icon: '◐' },
  done: { label: '已完成', icon: '✓' },
} as const;

/** 看板宽度偏好只记一个像素值，读写失败不影响看板本身。 */
const BOARD_WIDTH_KEY = 'agent-network-board-width';
const MIN_RESIZABLE_WIDTH = 760;
const SIDEBAR_FALLBACK_WIDTH = 300;
const KEYBOARD_STEP = 10;

/** 读取 tokens.css 的像素变量；非浏览器环境返回 undefined。 */
function readCssPixels(name: string): number | undefined {
  if (typeof document === 'undefined') return undefined;
  const value = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  return Number.isFinite(value) ? value : undefined;
}

/**
 * 看板宽度范围。平板抽屉最宽可覆盖整个视口；桌面必须给侧栏与聊天区留位，
 * 上限取 `--app-pane-max-ceiling` 与可用空间的较小值，从而突破 440 默认值。
 */
function readBoardLimits(): { min: number; max: number } {
  const min = readCssPixels('--app-pane-min') ?? 280;
  if (typeof window === 'undefined') return { min, max: readCssPixels('--app-pane-max-ceiling') ?? 1000 };
  if (window.innerWidth < 1200) return { min, max: Math.max(min, window.innerWidth) };
  const ceiling = readCssPixels('--app-pane-max-ceiling') ?? 1000;
  const sidebar = document.querySelector<HTMLElement>('.sidebar');
  const measured = sidebar ? sidebar.getBoundingClientRect().width : 0;
  const sidebarWidth =
    measured > 0 ? measured : (readCssPixels('--app-sidebar-width') ?? SIDEBAR_FALLBACK_WIDTH);
  const chatMin = readCssPixels('--app-chat-min') ?? 320;
  const resizerWidth = readCssPixels('--pane-resizer-width') ?? 6;
  return {
    min,
    max: Math.max(min, Math.min(ceiling, window.innerWidth - sidebarWidth - chatMin - resizerWidth)),
  };
}

function readStoredWidth(): number | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const value = Number.parseFloat(localStorage.getItem(BOARD_WIDTH_KEY) ?? '');
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch { return null; }
}

function storeWidth(width: number): void {
  try { localStorage.setItem(BOARD_WIDTH_KEY, String(Math.round(width))); }
  catch { /* 隐私模式只影响偏好记忆。 */ }
}

function clampBoardWidth(width: number): number {
  const { min, max } = readBoardLimits();
  return Math.max(min, Math.min(max, Math.round(width)));
}

type BoardItem = RoomBoardResult['items'][number];
type BoardColumn = keyof typeof columns;

/** 折叠行：状态 icon + 标题 + 进度；相关人员可换行完整显示；每个 doing 项独立一行并完整显示。展开区显示 summary。空行按需隐藏。 */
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
export function RoomBoardPane({ open, onClose, board, onQuotePerson, tabs }: {
  open: boolean;
  onClose: () => void;
  board: ReturnType<typeof useRoomBoard>;
  onQuotePerson: (person: RoomBoardPerson) => void;
  /** 右栏工作区 Tab 条；只由当前激活面板渲染。 */
  tabs?: ReactNode;
}) {
  const paneRef = useRef<HTMLElement>(null);
  const dragStart = useRef<{ x: number; width: number } | null>(null);
  const [limits, setLimits] = useState(readBoardLimits);
  const [resizable, setResizable] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth >= MIN_RESIZABLE_WIDTH);
  // 未拖拽过时保持 CSS 默认宽度，首屏布局不因本组件变化。
  const [width, setWidth] = useState<number | null>(() => {
    const stored = readStoredWidth();
    return stored === null ? null : clampBoardWidth(stored);
  });

  useEffect(() => {
    const onWindowResize = () => {
      const next = readBoardLimits();
      setLimits(next);
      setResizable(window.innerWidth >= MIN_RESIZABLE_WIDTH);
      // 移动端全屏不使用内联宽度，保留桌面偏好，避免一次手机访问把宽度永久夹小。
      if (window.innerWidth < MIN_RESIZABLE_WIDTH) return;
      setWidth((current) => current === null ? current : Math.max(next.min, Math.min(next.max, current)));
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, []);

  // 拖动结束 200ms 后再落盘，避免 pointermove 的每一帧都同步写 localStorage。
  useEffect(() => {
    if (width === null) return undefined;
    const timer = setTimeout(() => storeWidth(width), 200);
    return () => clearTimeout(timer);
  }, [width]);

  const resize = (next: number) => setWidth(clampBoardWidth(next));
  const currentWidth = () => paneRef.current?.getBoundingClientRect().width ?? width ?? 0;

  return <aside ref={paneRef} id="board-pane" className="board-pane" hidden={!open} aria-labelledby="board-title"
    style={resizable && width !== null
      ? { width: `${width}px`, flexBasis: `${width}px`, maxWidth: `${width}px` }
      : undefined}>
    <div
      id="board-resizer"
      className="board-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整群看板宽度"
      aria-controls="board-pane"
      tabIndex={0}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      aria-valuenow={width ?? Math.round(readCssPixels('--app-board-width') ?? 420)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        dragStart.current = { x: event.clientX, width: currentWidth() };
      }}
      onPointerMove={(event) => {
        const start = dragStart.current;
        if (start) resize(start.width + start.x - event.clientX);
      }}
      onPointerUp={(event) => {
        dragStart.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
      onLostPointerCapture={() => { dragStart.current = null; }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        resize(currentWidth() + (event.key === 'ArrowLeft' ? KEYBOARD_STEP : -KEYBOARD_STEP));
      }}
    />
    {tabs}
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
