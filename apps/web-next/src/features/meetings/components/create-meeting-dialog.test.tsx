import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { createMockMeeting } from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';
import { createTestQueryClient } from '@/test/render';
import type { SendMessageInput } from '@/features/messages/api/types';
import type { CreateMeetingInput } from '../api/types';
import { CreateMeetingDialog } from './create-meeting-dialog';

function renderDialog(parentRoomId = 'room_peri_close', parentRoomTitle = 'Peri 近端收口') {
  const onOpenChange = vi.fn();
  const onCreated = vi.fn();
  const onViewActive = vi.fn();
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <CreateMeetingDialog
            parentRoomId={parentRoomId}
            parentRoomTitle={parentRoomTitle}
            open
            onOpenChange={onOpenChange}
            onCreated={onCreated}
            onViewActive={onViewActive}
          />
        ),
      },
      { path: '/meetings/:meetingId', element: <div data-testid="meeting-route" /> },
    ],
    { initialEntries: ['/'] },
  );
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { router, onOpenChange, onCreated, onViewActive };
}

describe('CreateMeetingDialog', () => {
  it('requires at least one Agent and starts with the group-specific title', async () => {
    const user = userEvent.setup();
    renderDialog();

    const create = screen.getByRole('button', { name: '创建会议' });
    expect(create).toBeDisabled();
    expect(screen.getByLabelText<HTMLInputElement>('标题').value).toMatch(
      /^Peri 近端收口 会议 · \d{2}-\d{2} \d{2}:\d{2}$/,
    );

    await user.click(await screen.findByLabelText('Peri'));
    expect(create).toBeEnabled();
  });

  it('accepts up to eight Agents and disables the ninth', async () => {
    const user = userEvent.setup();
    const agents = Array.from({ length: 9 }, (_, index) => ({
      userId: `agent_${String(index + 1)}`,
      displayName: `Agent ${String(index + 1)}`,
    }));
    server.use(http.get('*/api/meetings/eligible-agents', () => HttpResponse.json({ agents })));
    renderDialog();

    for (let index = 1; index <= 8; index += 1) {
      await user.click(await screen.findByLabelText(`Agent ${String(index)}`));
    }
    expect(screen.getByText('已选择 8/8 位 Agent')).toBeInTheDocument();
    expect(screen.getByLabelText('Agent 9')).toBeDisabled();
    expect(screen.getByRole('button', { name: '创建会议' })).toBeEnabled();
  });

  it('rejects a title longer than 200 characters', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(await screen.findByLabelText('Peri'));

    const title = screen.getByLabelText('标题');
    expect(title).toHaveAttribute('maxLength', '200');
    fireEvent.change(title, { target: { value: 'x'.repeat(201) } });
    expect(screen.getByRole('button', { name: '创建会议' })).toBeDisabled();
  });

  it('reports that a group without Agents cannot create a meeting', async () => {
    renderDialog('room_web_next', 'WebNext 前端重写');

    expect(
      await screen.findByText('群里还没有 Agent，先邀请 Agent 再加入会议。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '创建会议' })).toBeDisabled();
  });

  it('creates the meeting, sends the topic to every selected Agent, and navigates', async () => {
    const user = userEvent.setup();
    const created: CreateMeetingInput[] = [];
    const sent: SendMessageInput[] = [];
    server.use(
      http.post('*/api/meetings', async ({ request }) => {
        const body = (await request.json()) as CreateMeetingInput;
        created.push(body);
        const result = createMockMeeting(body);
        if (result.kind !== 'ok') {
          return HttpResponse.json(
            { error: { code: 'INVALID_ARGUMENT', message: 'invalid' } },
            { status: 400 },
          );
        }
        return HttpResponse.json({ meeting: result.meeting, replayed: false }, { status: 201 });
      }),
      http.post('*/api/network/rooms/:roomId/messages', async ({ request }) => {
        sent.push((await request.json()) as SendMessageInput);
        return HttpResponse.json({
          message: { id: 'msg_meeting_topic' },
          deliveries: [],
          replayed: false,
        });
      }),
    );
    const { router, onCreated } = renderDialog();

    await user.click(await screen.findByLabelText('Peri'));
    await user.click(screen.getByLabelText('Orion'));
    fireEvent.change(screen.getByLabelText('议题或开场消息（可选）'), {
      target: { value: '今天先确认验收边界。' },
    });
    await user.click(screen.getByRole('button', { name: '创建会议' }));

    expect(await screen.findByTestId('meeting-route')).toBeInTheDocument();
    const path = router.state.location.pathname;
    expect(path).toMatch(/^\/meetings\/meeting_mock_/);
    expect(created[0]?.participantUserIds).toEqual(['agent_peri', 'agent_orion']);
    expect(created[0]?.title).toMatch(/^Peri 近端收口 会议 · /);
    expect(onCreated).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.body).toBe('今天先确认验收边界。');
    expect(sent[0]?.targets).toEqual([
      { userId: 'agent_peri', invoke: true },
      { userId: 'agent_orion', invoke: true },
    ]);
  });

  it('shows the active-meeting limit and links back to the active list', async () => {
    const user = userEvent.setup();
    for (let index = 0; index < 4; index += 1) {
      const seeded = createMockMeeting({
        parentRoomId: 'room_peri_close',
        participantUserIds: ['agent_peri'],
        requestId: `seed-limit-${String(index)}`,
        title: `已达上限前的会议 ${String(index + 1)}`,
      });
      expect(seeded.kind).toBe('ok');
    }
    const { onViewActive } = renderDialog();

    await user.click(await screen.findByLabelText('Peri'));
    await user.click(screen.getByRole('button', { name: '创建会议' }));

    const limit = await screen.findByTestId('meeting-limit-error');
    expect(limit).toHaveTextContent('进行中的会议已达上限（5 场）');
    expect(limit).toHaveTextContent('请先结束一场会议');
    await user.click(screen.getByRole('button', { name: '查看进行中' }));
    expect(onViewActive).toHaveBeenCalledTimes(1);
  });
});
