import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { seedMockInvitation } from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';
import { renderAtPath } from '@/test/render';
import type { InboxEvent, InboxPage } from '../api/types';
import { InboxPanel } from './inbox-panel';

function event(overrides: Partial<InboxEvent>): InboxEvent {
  return {
    id: 'evt_test',
    streamKey: 'inbox:user_grok_build',
    seq: '1',
    type: 'delivery.created',
    entityType: 'delivery',
    entityId: 'delivery_test',
    payload: {},
    createdAt: '2026-11-04T10:00:00.000Z',
    ...overrides,
  };
}

function page(overrides: Partial<InboxPage>): InboxPage {
  return {
    events: [],
    nextCursor: null,
    hasMore: false,
    watermark: '0',
    pendingCount: 1,
    ...overrides,
  };
}

function renderInbox(open = true) {
  return renderAtPath(<InboxPanel open={open} onOpenChange={() => undefined} />, {
    path: '*',
    initialEntry: '/messages/room_peri_close',
  });
}

describe('inbox panel', () => {
  it('shows the pending badge and switches between read-only categories', async () => {
    const user = userEvent.setup();
    renderInbox();

    const dialog = await screen.findByRole('dialog', { name: '收件箱' });
    expect(await within(dialog).findByText('收到新的处理请求')).toBeInTheDocument();
    expect(within(dialog).getByRole('tab', { name: /待处理/ })).toHaveTextContent('1');

    await user.click(within(dialog).getByRole('tab', { name: '回执' }));
    expect(await within(dialog).findByText('处理请求已被领取')).toBeInTheDocument();
    expect(within(dialog).getByText('处理请求已完成')).toBeInTheDocument();
    expect(
      within(dialog).getByText('已检查时间线渲染与移动端返回路径，结果见验收目录。'),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole('tab', { name: '全部' }));
    expect(await within(dialog).findByText('收到新的处理请求')).toBeInTheDocument();
    expect(within(dialog).getByText('处理请求已被领取')).toBeInTheDocument();
  });

  it('walks every inbox page towards the head automatically', async () => {
    server.use(
      http.get('*/api/network/inbox', ({ request }) => {
        const url = new URL(request.url);
        const afterSeq = url.searchParams.get('afterSeq');
        if (afterSeq === null) {
          return HttpResponse.json(
            page({
              events: [event({ id: 'evt_page_1', seq: '1', payload: { status: 'pending' } })],
              nextCursor: '1',
              hasMore: true,
              watermark: '2',
            }),
          );
        }
        return HttpResponse.json(
          page({
            events: [
              event({
                id: 'evt_page_2',
                seq: '2',
                type: 'delivery.completed',
                payload: { status: 'completed' },
                createdAt: '2026-11-04T11:00:00.000Z',
              }),
            ],
            nextCursor: '2',
            watermark: '2',
          }),
        );
      }),
    );

    renderInbox();
    expect(await screen.findByText('处理请求已完成')).toBeInTheDocument();
    expect(screen.getByText('收到新的处理请求')).toBeInTheDocument();
  });

  it('opens the related room and message from an event', async () => {
    const user = userEvent.setup();
    const { router } = renderInbox();
    const dialog = await screen.findByRole('dialog', { name: '收件箱' });

    await user.click(within(dialog).getByRole('tab', { name: '回执' }));
    const open = await within(dialog).findByTestId('inbox-open-evt_mock_completed_web_next');
    await user.click(open);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/messages/room_web_next');
    });
    expect(router.state.location.search).toBe('?message=msg_room_web_next_31');
  });

  it('shows empty and error states with a working retry', async () => {
    let listCalls = 0;
    server.use(
      http.get('*/api/network/inbox', ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get('limit') === '1') {
          return HttpResponse.json(page({ events: [], pendingCount: 0 }));
        }
        listCalls += 1;
        if (listCalls === 1) {
          return HttpResponse.json(
            { error: { code: 'UNAVAILABLE', message: '收件箱暂不可用' } },
            { status: 503 },
          );
        }
        return HttpResponse.json(page({ events: [], pendingCount: 0 }));
      }),
    );
    const user = userEvent.setup();
    renderInbox();

    expect(await screen.findByRole('alert')).toHaveTextContent('收件箱加载失败');
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('这里还没有记录')).toBeInTheDocument();
  });

  it('lists my invitations, accepts one and opens the room', async () => {
    const invitation = seedMockInvitation({
      roomId: 'room_peri_close',
      roomTitle: 'Peri 近端收口（非 V6）',
    });
    const user = userEvent.setup();
    const { router } = renderInbox();
    const dialog = await screen.findByRole('dialog', { name: '收件箱' });

    await user.click(within(dialog).getByRole('tab', { name: /我的邀请/ }));
    expect(await within(dialog).findByText('Peri 近端收口（非 V6）')).toBeInTheDocument();
    expect(within(dialog).getByText(/林可 邀请你加入/)).toBeInTheDocument();

    await user.click(within(dialog).getByTestId(`accept-invitation-${invitation.id}`));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/messages/room_peri_close');
    });
  });

  it('declines an invitation and removes it from the pending list', async () => {
    const invitation = seedMockInvitation({
      roomId: 'room_web_next',
      roomTitle: 'WebNext 前端重写',
    });
    const user = userEvent.setup();
    renderInbox();
    const dialog = await screen.findByRole('dialog', { name: '收件箱' });

    await user.click(within(dialog).getByRole('tab', { name: /我的邀请/ }));
    const row = await within(dialog).findByTestId(`invitation-row-${invitation.id}`);
    await user.click(within(row).getByTestId(`decline-invitation-${invitation.id}`));

    await waitFor(() => {
      expect(
        within(dialog).queryByTestId(`invitation-row-${invitation.id}`),
      ).not.toBeInTheDocument();
    });
    expect(await within(dialog).findByText('没有待处理的邀请')).toBeInTheDocument();
  });

  it('shows the invitation empty state', async () => {
    const user = userEvent.setup();
    renderInbox();
    const dialog = await screen.findByRole('dialog', { name: '收件箱' });

    await user.click(within(dialog).getByRole('tab', { name: /我的邀请/ }));
    expect(await within(dialog).findByText('没有待处理的邀请')).toBeInTheDocument();
  });
});
