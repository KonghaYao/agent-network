import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '@/lib/mock/server';
import { FakeEventSource } from '@/test/fake-event-source';
import { renderAtPath } from '@/test/render';
import { MeetingPage } from './meeting-page';

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: {
    count: number;
    estimateSize: (index: number) => number;
    getItemKey: (index: number) => string | number | bigint;
  }) => {
    const items = Array.from({ length: options.count }, (_, index) => {
      const size = options.estimateSize(index);
      return { index, key: options.getItemKey(index), start: 0, end: size, size, lane: 0 };
    });
    return {
      getVirtualItems: () => items,
      getTotalSize: () => items.reduce((total, item) => total + item.size, 0),
      measureElement: () => undefined,
      scrollToIndex: () => undefined,
      scrollToEnd: () => undefined,
      isAtEnd: () => true,
      getDistanceFromEnd: () => 0,
    };
  },
}));

function renderMeeting(meetingId: string) {
  return renderAtPath(<MeetingPage />, {
    path: '/meetings/:meetingId',
    initialEntry: `/meetings/${meetingId}`,
  });
}

describe('MeetingPage', () => {
  beforeEach(() => {
    vi.stubGlobal('EventSource', FakeEventSource);
    FakeEventSource.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders ChatPane and meeting actions for a participant', async () => {
    renderMeeting('meeting_active_peri');

    expect(await screen.findByTestId('meeting-participant-page')).toBeInTheDocument();
    expect(await screen.findByTestId('composer')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Peri 近端收口 · 验收会议' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '结束会议' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '管理参与者' })).toBeInTheDocument();
  });

  it('shows only metadata, summary, and participants to a non-participant', async () => {
    const messageRequests: string[] = [];
    const roomRequests: string[] = [];
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', ({ params }) => {
        messageRequests.push(String((params as { roomId?: string }).roomId ?? ''));
        return HttpResponse.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
      }),
      http.get('*/api/network/rooms/:roomId', ({ params }) => {
        roomRequests.push(String((params as { roomId?: string }).roomId ?? ''));
        return HttpResponse.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
      }),
    );

    renderMeeting('meeting_archived_observer');

    expect(await screen.findByTestId('meeting-observer-page')).toBeInTheDocument();
    expect(screen.getByText('你不是本场会议的参与者，只能查看会议纪要')).toBeInTheDocument();
    expect(screen.getByText('Agent 投递复盘')).toBeInTheDocument();
    expect(screen.getByText(/参与者完成了投递链路检查。/)).toBeInTheDocument();
    expect(screen.getByText('Peri')).toBeInTheDocument();
    expect(screen.getByText('Orion')).toBeInTheDocument();
    expect(screen.queryByTestId('composer')).toBeNull();
    expect(screen.queryByRole('log', { name: '消息时间线' })).toBeNull();
    expect(messageRequests).toHaveLength(0);
    expect(roomRequests).toHaveLength(0);
  });

  it('renders an archived transcript as read-only without a composer', async () => {
    renderMeeting('meeting_archived_peri');

    expect(await screen.findByTestId('meeting-archived-banner')).toBeInTheDocument();
    expect(screen.getByTestId('meeting-summary-card')).toHaveTextContent('回归通过');
    expect(screen.queryByTestId('composer')).toBeNull();
    await waitFor(() => {
      expect(screen.getByText('回归结论已经整理完，纪要稍后同步。')).toBeInTheDocument();
    });
    expect(screen.getByRole('heading', { name: '发布前回归检查' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '结束会议' })).toBeNull();
  });
});
