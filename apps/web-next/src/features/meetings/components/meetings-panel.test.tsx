import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { mockRooms } from '@/lib/mock/fixtures';
import { getMockMeeting } from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';
import { renderAtPath } from '@/test/render';
import type { MeetingView } from '../api/types';
import { MeetingsPanel, MeetingsButton } from './meetings-panel';

function renderPanel(parentRoomId = 'room_peri_close') {
  return renderAtPath(
    <MeetingsPanel
      parentRoomId={parentRoomId}
      parentRoomTitle={mockRooms[0]?.title ?? '群聊'}
      open
      onOpenChange={() => undefined}
    />,
    { path: '/', initialEntry: '/' },
  );
}

function emptyPage() {
  return HttpResponse.json({ meetings: [], nextCursor: null, hasMore: false });
}

function activeMeeting(): MeetingView {
  const meeting = getMockMeeting('meeting_active_peri');
  if (meeting === null) throw new Error('active meeting fixture missing');
  return meeting;
}

describe('MeetingsPanel', () => {
  it('shows the active count on the meeting entry', async () => {
    const user = userEvent.setup();
    renderAtPath(
      <MeetingsButton parentRoomId="room_peri_close" parentRoomTitle="Peri 近端收口" />,
      { path: '/', initialEntry: '/' },
    );

    const button = screen.getByRole('button', { name: '会议' });
    expect(await within(button).findByText('1')).toBeInTheDocument();
    await user.click(button);
    expect(await screen.findByTestId('meetings-panel')).toBeInTheDocument();
  });

  it('lists active and archived meetings with summary state', async () => {
    const user = userEvent.setup();
    renderPanel();

    expect(await screen.findByText('Peri 近端收口 · 验收会议')).toBeInTheDocument();
    expect(screen.getByTestId('meeting-item-meeting_active_peri')).toHaveTextContent('3 位参与者');

    await user.click(screen.getByRole('tab', { name: '已归档' }));
    expect(await screen.findByText('发布前回归检查')).toBeInTheDocument();
    const archived = screen.getByTestId('meeting-item-meeting_archived_peri');
    expect(within(archived).getByText(/纪要已生成（内联）/)).toBeInTheDocument();
    expect(
      within(screen.getByTestId('meeting-item-meeting_archived_peri')).getByRole('link', {
        name: '查看对话',
      }),
    ).toHaveAttribute('href', '/meetings/meeting_archived_peri');
    const observer = screen.getByTestId('meeting-item-meeting_archived_observer');
    expect(within(observer).getByRole('link', { name: '查看纪要' })).toBeInTheDocument();
    expect(within(observer).queryByRole('link', { name: '查看对话' })).toBeNull();
  });

  it('shows the empty state and starts a meeting directly with only the creator', async () => {
    let posted: { participantUserIds?: unknown } | null = null;
    server.use(
      http.get('*/api/meetings', emptyPage),
      http.post('*/api/meetings', async ({ request }) => {
        posted = (await request.json()) as { participantUserIds?: unknown };
        return HttpResponse.json({ meeting: activeMeeting(), replayed: false }, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    renderPanel();

    expect(
      await screen.findByText('还没有会议。发起后只有你自己，@ 群里的成员或 Agent 会自动入会。'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '发起会议' }));
    await waitFor(() => {
      expect(posted?.participantUserIds).toEqual([]);
    });
  });

  it('renders a loading skeleton while meetings load', () => {
    renderPanel();
    expect(screen.getByTestId('meetings-loading')).toHaveAttribute('aria-busy', 'true');
  });

  it('shows the real error and retries the request', async () => {
    const user = userEvent.setup();
    let fail = true;
    server.use(
      http.get('*/api/meetings', () =>
        fail
          ? HttpResponse.json(
              { error: { code: 'UNAVAILABLE', message: '会议列表暂时不可用' } },
              { status: 503 },
            )
          : HttpResponse.json({
              meetings: [activeMeeting()],
              nextCursor: null,
              hasMore: false,
            }),
      ),
    );
    renderPanel();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('会议列表暂时不可用');
    fail = false;
    await user.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('Peri 近端收口 · 验收会议')).toBeInTheDocument();
  });

  it('retries a failed next page without losing the first page', async () => {
    const user = userEvent.setup();
    let failNextPage = true;
    const first = activeMeeting();
    const second: MeetingView = {
      ...first,
      id: 'meeting_active_second',
      roomId: 'room_meeting_active_second',
      title: '第二场进行中会议',
    };
    server.use(
      http.get('*/api/meetings', ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        if (cursor === null) {
          return HttpResponse.json({
            meetings: [first],
            nextCursor: '1',
            hasMore: true,
          });
        }
        if (failNextPage) {
          return HttpResponse.json(
            { error: { code: 'UNAVAILABLE', message: '下一页加载失败' } },
            { status: 503 },
          );
        }
        return HttpResponse.json({
          meetings: [second],
          nextCursor: null,
          hasMore: false,
        });
      }),
    );
    renderPanel();

    expect(await screen.findByText(first.title)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '加载更多' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('加载更多失败');
    expect(screen.getByText(first.title)).toBeInTheDocument();

    failNextPage = false;
    await user.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByText(second.title)).toBeInTheDocument();
  });

  it('keeps the 390px sheet single-column and free of fixed-width rows', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    });
    fireEvent(window, new Event('resize'));
    renderPanel();

    const panel = await screen.findByTestId('meetings-panel');
    const item = await screen.findByTestId('meeting-item-meeting_active_peri');
    expect(panel).toHaveClass('w-full', 'max-w-none');
    expect(item).toHaveClass('min-w-0', 'flex-wrap');
    expect(within(panel).queryByText(/群内进行中和已归档的会议/)).toBeInTheDocument();
    expect(panel.className).not.toMatch(/overflow-x-auto/);
    expect(item.className).not.toMatch(/w-\[\d+px\]/);
  });
});
