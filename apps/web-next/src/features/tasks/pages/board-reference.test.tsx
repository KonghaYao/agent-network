import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import { getMockProjectDetail, listMockTasks } from '@/lib/mock/project-state';
import { server } from '@/lib/mock/server';
import type { TaskView } from '@/lib/api/types';
import { resetComposerDrafts } from '@/features/messages/lib/composer-draft';

const PROJECT_ID = 'prj_peri_close';
const CURRENT_ROOM = 'room_peri_close';
const SOURCE_ROOM = 'room_web_next';

function mockTask(overrides: Partial<TaskView> = {}, readonly = false, unlinkedSource = false) {
  const detail = getMockProjectDetail(PROJECT_ID);
  const base = listMockTasks(PROJECT_ID)[0];
  if (detail === null || base === undefined) throw new Error('Mock project fixture missing');
  const task: TaskView = {
    ...base,
    id: 'task_reference',
    title: '引用验收任务',
    assigneeUserId: 'agent_peri',
    assigneeDisplayName: 'Peri',
    sourceRoomId: SOURCE_ROOM,
    sourceRoomTitle: 'WebNext 前端重写',
    ...overrides,
  };
  server.use(
    http.get(`*/api/projects/${PROJECT_ID}`, () =>
      HttpResponse.json({
        ...detail,
        project: { ...detail.project, role: readonly ? 'viewer' : detail.project.role },
        rooms: unlinkedSource
          ? detail.rooms
          : [
              ...detail.rooms,
              {
                roomId: SOURCE_ROOM,
                roomKind: 'group',
                title: 'WebNext 前端重写',
                linkedAt: detail.rooms[0]?.linkedAt,
              },
            ],
      }),
    ),
    http.get(`*/api/projects/${PROJECT_ID}/tasks`, () => HttpResponse.json({ tasks: [task] })),
  );
  const sends = vi.fn();
  server.use(
    http.post('*/api/rooms/:roomId/messages', () => {
      sends();
      return HttpResponse.json({}, { status: 500 });
    }),
  );
  return { task, sends };
}

async function clickReference() {
  const button = await screen.findByRole('button', { name: '引用任务：引用验收任务' });
  fireEvent.click(button);
  return button;
}

afterEach(() => {
  resetComposerDrafts();
  vi.unstubAllGlobals();
});

describe('Board 引用到项目聊天', () => {
  it('只读成员也能用独立按钮引用，优先切到来源会话并插入正文，不直接发送', async () => {
    const { sends } = mockTask({}, true);
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board?room=${CURRENT_ROOM}`);
    await screen.findByRole('textbox', { name: '消息正文' });
    const button = await clickReference();
    expect(button.tagName).toBe('BUTTON');
    expect(button).not.toHaveAttribute('tabindex', '-1');
    expect(button).toHaveTextContent('引用');
    await waitFor(() => {
      expect(router.state.location.search).toBe(`?room=${SOURCE_ROOM}`);
    });
    expect(await screen.findByTestId('reference-bar')).toHaveTextContent('引用验收任务');
    expect(screen.getByRole('tab', { name: 'WebNext 前端重写' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '消息正文' });
    expect(textarea.value).toContain('引用任务：引用验收任务');
    await waitFor(() => {
      expect(textarea).toHaveFocus();
    });
    expect(sends).not.toHaveBeenCalled();
  });

  it.each([
    { sourceRoomId: null, sourceHidden: false },
    { sourceRoomId: SOURCE_ROOM, sourceHidden: true },
  ])('无可用来源会话时使用当前 ?room：%j', async (overrides) => {
    const { sends } = mockTask(overrides);
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board?room=${CURRENT_ROOM}`);
    await clickReference();
    expect(await screen.findByTestId('reference-bar')).toBeInTheDocument();
    expect(router.state.location.search).toBe(`?room=${CURRENT_ROOM}`);
    expect(sends).not.toHaveBeenCalled();
  });

  it.each(['', '?room=coordinator'])(
    '无来源也未选房间时只提示，不插入或发送：%s',
    async (search) => {
      const { sends } = mockTask({ sourceRoomId: null });
      const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board${search}`);
      await clickReference();
      expect(await screen.findByText('请先选择一个会话')).toBeInTheDocument();
      expect(screen.queryByTestId('reference-bar')).not.toBeInTheDocument();
      expect(router.state.location.search).toBe(search);
      expect(sends).not.toHaveBeenCalled();
    },
  );

  it('切换会话清空引用及自动 @，返回时原有草稿不受影响', async () => {
    mockTask({ sourceRoomId: CURRENT_ROOM });
    renderProjectAt(`/projects/${PROJECT_ID}/board?room=${CURRENT_ROOM}`);
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '消息正文' });
    fireEvent.change(textarea, { target: { value: '原有草稿' } });
    await clickReference();
    expect(await screen.findByTestId('reference-bar')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'WebNext 前端重写' }));
    await waitFor(() => {
      expect(screen.queryByTestId('reference-bar')).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Peri 近端收口（非 V6）' }));
    const restored = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '消息正文' });
    expect(restored.value).toBe('原有草稿');
    expect(screen.queryByTestId('reference-bar')).not.toBeInTheDocument();
    expect(screen.queryByText('提醒 Peri')).not.toBeInTheDocument();
  });

  it('来源未列在项目 tabs 中时仍经同一选择逻辑打开，权限留给房间接口', async () => {
    mockTask({}, false, true);
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/board?room=${CURRENT_ROOM}`);
    await clickReference();
    expect(await screen.findByTestId('reference-bar')).toBeInTheDocument();
    expect(router.state.location.search).toBe(`?room=${SOURCE_ROOM}`);
    expect(screen.getByRole('tab', { name: '任务来源会话' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('390px 保持可收缩结构，长标题截断；引用后关闭移动侧栏', async () => {
    vi.stubGlobal('innerWidth', 390);
    mockTask({ title: '引用验收任务', assigneeDisplayName: '很长的负责人'.repeat(40) });
    renderProjectAt(`/projects/${PROJECT_ID}/board?room=${CURRENT_ROOM}`);
    fireEvent.click(await screen.findByRole('button', { name: '打开项目侧栏' }));
    const panel = screen.getByRole('complementary', { name: '项目上下文' });
    expect(panel.className).toContain('w-[92vw]');
    expect(panel.className).toContain('translate-x-0');
    await clickReference();
    const bar = await screen.findByTestId('reference-bar');
    expect(panel.className).toContain('translate-x-full');
    expect(bar).toHaveClass('min-w-0', 'overflow-hidden');
    const title = within(bar).getByText('引用验收任务');
    expect(title).toHaveClass('truncate');
    expect(title.parentElement).toHaveClass('min-w-0', 'flex-1');
    expect(within(bar).getByRole('button', { name: '取消任务引用' })).toHaveClass('shrink-0');
    expect(screen.getByTestId('composer')).toHaveClass('min-w-0');
  });
});
