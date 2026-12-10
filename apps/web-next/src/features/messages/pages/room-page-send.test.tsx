import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoomDetail, SendMessageInput } from '@/features/messages/api/types';
import { mockMe } from '@/lib/mock/fixtures';
import { getNetworkState, getRoomDetail, sendMockMessage } from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';
import { renderAtPath } from '@/test/render';
import { resetComposerDrafts } from '../lib/composer-draft';
import { outboxStorageKey, upsertOutbox } from '../lib/message-outbox';
import { RoomPage } from './room-page';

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

function renderRoom(entry = '/messages/room_peri_close') {
  return renderAtPath(<RoomPage />, { path: '/messages/:roomId', initialEntry: entry });
}

function postHandler(
  bodies: SendMessageInput[],
  beforeResponse?: (body: SendMessageInput, index: number) => Response | null,
) {
  return http.post('*/api/network/rooms/:roomId/messages', async ({ params, request }) => {
    const body = (await request.json()) as SendMessageInput;
    bodies.push(body);
    const failure = beforeResponse?.(body, bodies.length - 1);
    if (failure !== undefined && failure !== null) return failure;

    const roomId = String((params as { roomId?: string }).roomId ?? '');
    const result = sendMockMessage(roomId, body);
    if (result.kind === 'ok') return HttpResponse.json(result.result);
    return HttpResponse.json(
      { error: { code: 'INVALID_ARGUMENT', message: result.kind } },
      { status: 400 },
    );
  });
}

function roomDetailHandler(mutate: (room: RoomDetail) => RoomDetail) {
  return http.get('*/api/network/rooms/:roomId', ({ params }) => {
    const roomId = String((params as { roomId?: string }).roomId ?? '');
    const room = getRoomDetail(roomId);
    if (room === null) {
      return HttpResponse.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
    }
    return HttpResponse.json({ room: mutate(room) });
  });
}

afterEach(() => {
  resetComposerDrafts();
  window.localStorage.clear();
});

describe('RoomPage sending', () => {
  it('sends the server payload, shows an optimistic row, then replaces it', async () => {
    const bodies: SendMessageInput[] = [];
    const releaseGate: { release: (() => void) | null } = { release: null };
    const gate = new Promise<void>((resolve) => {
      releaseGate.release = resolve;
    });
    server.use(
      http.post('*/api/network/rooms/:roomId/messages', async ({ params, request }) => {
        const body = (await request.json()) as SendMessageInput;
        bodies.push(body);
        await gate;
        const roomId = String((params as { roomId?: string }).roomId ?? '');
        const result = sendMockMessage(roomId, body);
        return result.kind === 'ok'
          ? HttpResponse.json(result.result)
          : HttpResponse.json({ error: { code: 'INVALID_ARGUMENT' } }, { status: 400 });
      }),
    );
    renderRoom();

    const textarea = await screen.findByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '乐观插入测试' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(document.querySelector('[data-optimistic-state="sending"]')).not.toBeNull();
    });
    const pendingRow = document.querySelector('[data-optimistic-state="sending"]') as HTMLElement;
    expect(within(pendingRow).getByText('发送中…')).toBeInTheDocument();

    releaseGate.release?.();
    await waitFor(() => {
      expect(document.querySelector('[data-optimistic-state]')).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByText('乐观插入测试')).toBeInTheDocument();
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.body).toBe('乐观插入测试\n@Peri ');
    expect(bodies[0]?.bodyFormat).toBe('markdown');
    expect(bodies[0]?.replyToMessageId).toBeNull();
    // room_peri_close has room-level membershipGeneration '7'; every member
    // (including the sender) is on generation '1'. The send contract checks
    // the sender's own membership row.
    expect(bodies[0]?.senderMembershipGeneration).toBe('1');
    expect(bodies[0]?.requestId).toMatch(/[0-9a-f-]{36}/);
    expect(bodies[0]?.clientMessageId).toMatch(/[0-9a-f-]{36}/);
  });

  it('omits the generation when the sender is not in the member list', async () => {
    const bodies: SendMessageInput[] = [];
    server.use(
      roomDetailHandler((room) => ({
        ...room,
        members: room.members.filter((member) => member.userId !== mockMe.user.id),
      })),
      postHandler(bodies),
    );
    renderRoom();

    const textarea = await screen.findByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '没有成员代数也要能发' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    expect(bodies[0] === undefined || 'senderMembershipGeneration' in bodies[0]).toBe(false);
    await waitFor(() => {
      expect(screen.getByText('没有成员代数也要能发')).toBeInTheDocument();
    });
  });

  it('refreshes the member generation and retries a stale send exactly once', async () => {
    const bodies: SendMessageInput[] = [];
    let senderGeneration = '1';
    server.use(
      roomDetailHandler((room) => ({
        ...room,
        members: room.members.map((member) =>
          member.userId === mockMe.user.id ? { ...member, generation: senderGeneration } : member,
        ),
      })),
      http.post('*/api/network/rooms/:roomId/messages', async ({ params, request }) => {
        const body = (await request.json()) as SendMessageInput;
        bodies.push(body);
        if (bodies.length === 1) {
          senderGeneration = '2';
          return HttpResponse.json(
            { error: { code: 'MEMBERSHIP_GENERATION_STALE', message: 'stale' } },
            { status: 409 },
          );
        }
        const roomId = String((params as { roomId?: string }).roomId ?? '');
        const result = sendMockMessage(roomId, body);
        return result.kind === 'ok'
          ? HttpResponse.json(result.result)
          : HttpResponse.json({ error: { code: 'INVALID_ARGUMENT' } }, { status: 400 });
      }),
    );
    renderRoom();

    const textarea = await screen.findByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '刷新后代数重试' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(bodies).toHaveLength(2);
    });
    expect(bodies[0]?.senderMembershipGeneration).toBe('1');
    expect(bodies[1]?.senderMembershipGeneration).toBe('2');
    expect(bodies[1]?.requestId).toBe(bodies[0]?.requestId);
    expect(bodies[1]?.clientMessageId).toBe(bodies[0]?.clientMessageId);

    await waitFor(() => {
      expect(document.querySelector('[data-optimistic-state]')).toBeNull();
    });
    expect(screen.getAllByText('刷新后代数重试')).toHaveLength(1);
  });

  it('keeps the draft and reuses ids when retrying a failed send', async () => {
    const bodies: SendMessageInput[] = [];
    server.use(
      postHandler(bodies, (_body, index) =>
        index === 0
          ? HttpResponse.json({ error: { code: 'UNAVAILABLE', message: 'down' } }, { status: 503 })
          : null,
      ),
    );
    renderRoom();

    const textarea = await screen.findByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '重试不重复' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(await screen.findByTestId('composer-error')).toHaveTextContent('服务暂时不可用');
    expect(document.querySelector('[data-optimistic-state="failed"]')).not.toBeNull();
    expect(textarea).toHaveValue('重试不重复');
    expect(screen.getByTestId('message-outbox-bar')).toHaveTextContent('重试不重复');

    fireEvent.click(screen.getByRole('button', { name: '重试发送' }));
    await waitFor(() => {
      expect(bodies).toHaveLength(2);
    });
    expect(bodies[1]?.clientMessageId).toBe(bodies[0]?.clientMessageId);
    expect(bodies[1]?.requestId).toBe(bodies[0]?.requestId);
    await waitFor(() => {
      expect(document.querySelector('[data-optimistic-state]')).toBeNull();
    });
    expect(screen.getByText('重试不重复')).toBeInTheDocument();
  });

  it('restores a failed outbox after reload and retries with the same ids', async () => {
    const bodies: SendMessageInput[] = [];
    server.use(
      postHandler(bodies, (_body, index) =>
        index === 0
          ? HttpResponse.json({ error: { code: 'UNAVAILABLE', message: 'down' } }, { status: 503 })
          : null,
      ),
    );
    renderRoom();

    const textarea = await screen.findByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '刷新后重试' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(await screen.findByTestId('message-outbox-bar')).toHaveTextContent('刷新后重试');

    const first = bodies[0]!;
    cleanup();
    renderRoom();

    const bar = await screen.findByTestId('message-outbox-bar');
    expect(bar).toHaveTextContent('刷新后重试');
    // The send-status reconciliation finds nothing because the first POST was
    // rejected, so the failed intent is still retryable.
    await waitFor(() => {
      expect(bar).toHaveTextContent(/服务暂时不可用/);
    });
    fireEvent.click(within(bar).getByRole('button', { name: /^重试发送/ }));

    await waitFor(() => {
      expect(bodies).toHaveLength(2);
    });
    expect(bodies[1]?.clientMessageId).toBe(first.clientMessageId);
    expect(bodies[1]?.requestId).toBe(first.requestId);
    await waitFor(() => {
      expect(screen.queryByTestId('message-outbox-bar')).not.toBeInTheDocument();
    });
    expect(
      getNetworkState()
        .messages.get('room_peri_close')
        ?.filter((message) => message.body.startsWith('刷新后重试')),
    ).toHaveLength(1);
    expect(
      Array.from(document.querySelectorAll('[data-message-id]')).filter((row) =>
        row.textContent?.includes('刷新后重试'),
      ),
    ).toHaveLength(1);
  });

  it('picks up a failed outbox entry written by another tab', async () => {
    renderRoom();
    await screen.findByLabelText('消息正文');

    const now = Date.now();
    upsertOutbox(mockMe.user.id, {
      id: 'cross-tab-client',
      roomId: 'room_peri_close',
      identity: {
        key: 'cross-tab-key',
        requestId: 'cross-tab-request',
        clientMessageId: 'cross-tab-client',
      },
      body: '另一标签页的失败消息',
      bodyFormat: 'markdown',
      replyToMessageId: null,
      targets: [],
      attachments: [],
      state: 'failed',
      error: '服务暂时不可用',
      retryable: true,
      messageId: null,
      roomSeq: null,
      createdAt: now,
      updatedAt: now,
    });
    window.dispatchEvent(new StorageEvent('storage', { key: outboxStorageKey(mockMe.user.id) }));

    expect(await screen.findByTestId('message-outbox-bar')).toHaveTextContent(
      '另一标签页的失败消息',
    );
  });

  it('reconciles a lost send response on reload without resending', async () => {
    const bodies: SendMessageInput[] = [];
    server.use(
      http.post('*/api/network/rooms/:roomId/messages', async ({ params, request }) => {
        const body = (await request.json()) as SendMessageInput;
        bodies.push(body);
        const roomId = String((params as { roomId?: string }).roomId ?? '');
        const result = sendMockMessage(roomId, body);
        if (result.kind !== 'ok') {
          return HttpResponse.json({ error: { code: 'INVALID_ARGUMENT' } }, { status: 400 });
        }
        // Commit happened, but the browser never sees the response.
        return HttpResponse.error();
      }),
    );
    renderRoom();

    const textarea = await screen.findByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '响应丢失也不重复' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(await screen.findByTestId('message-outbox-bar')).toHaveTextContent('响应丢失也不重复');

    cleanup();
    renderRoom();

    await waitFor(() => {
      expect(screen.queryByTestId('message-outbox-bar')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getAllByText('响应丢失也不重复').length).toBeGreaterThan(0);
    });
    expect(
      getNetworkState()
        .messages.get('room_peri_close')
        ?.filter((message) => message.body.startsWith('响应丢失也不重复')),
    ).toHaveLength(1);
    expect(
      Array.from(document.querySelectorAll('[data-message-id]')).filter((row) =>
        row.textContent?.includes('响应丢失也不重复'),
      ),
    ).toHaveLength(1);
    expect(bodies).toHaveLength(1);
  });

  it('shows TARGET_INVALID inline and keeps the draft', async () => {
    server.use(
      http.post('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(
          { error: { code: 'TARGET_INVALID', message: 'not a member' } },
          { status: 400 },
        ),
      ),
    );
    renderRoom();

    const textarea = await screen.findByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '目标已经离开' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(await screen.findByTestId('composer-error')).toHaveTextContent('已不是会话成员');
    expect(textarea).toHaveValue('目标已经离开');
  });

  it('sends replyToMessageId from the reply action', async () => {
    const bodies: SendMessageInput[] = [];
    server.use(postHandler(bodies));
    renderRoom();

    await screen.findByLabelText('消息正文');
    const sourceRow = await waitFor(() => {
      const row = document.querySelector('[data-message-id="msg_room_peri_close_120"]');
      expect(row).not.toBeNull();
      return row as HTMLElement;
    });
    fireEvent.click(within(sourceRow).getByRole('button', { name: '回复 Peri' }));
    expect(screen.getByTestId('reply-bar')).toHaveTextContent('回复 Peri');

    const textarea = screen.getByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '这条是回复' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    expect(bodies[0]?.replyToMessageId).toBe('msg_room_peri_close_120');
    await waitFor(() => {
      expect(screen.queryByTestId('reply-bar')).not.toBeInTheDocument();
    });
  });
});

describe('RoomPage mention suggestions freshness', () => {
  it('refetches suggestions after a successful send', async () => {
    const bodies: SendMessageInput[] = [];
    let requests = 0;
    server.use(
      http.get('*/api/network/rooms/:roomId/mention-suggestions', () => {
        requests += 1;
        return HttpResponse.json({ suggestions: [] });
      }),
      postHandler(bodies),
    );
    renderRoom();

    const textarea = await screen.findByLabelText('消息正文');
    await waitFor(() => {
      expect(requests).toBeGreaterThan(0);
    });
    const before = requests;

    fireEvent.change(textarea, { target: { value: '刷新建议' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    await waitFor(() => {
      expect(requests).toBeGreaterThan(before);
    });
  });
});

describe('RoomPage agent dispatch defaults', () => {
  it('sends mention + invoke when an Agent is picked in a group', async () => {
    const bodies: SendMessageInput[] = [];
    server.use(postHandler(bodies));
    renderRoom();

    const textarea = await screen.findByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '@Peri' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(textarea).toHaveValue('@Peri ');
    });

    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    expect(bodies[0]?.targets).toEqual([{ userId: 'agent_peri', mention: true, invoke: true }]);
  });

  it('auto-invokes the peer Agent in a direct room', async () => {
    const bodies: SendMessageInput[] = [];
    server.use(postHandler(bodies));
    renderRoom('/messages/room_peri_agent');

    const textarea = await screen.findByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '直聊自动派活' } });
    expect(screen.getByRole('button', { name: /发送并派活/ })).toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    expect(bodies[0]?.targets).toEqual([{ userId: 'agent_peri', invoke: true }]);
  });

  it('does not auto-invoke a direct human peer', async () => {
    const bodies: SendMessageInput[] = [];
    server.use(postHandler(bodies));
    renderRoom('/messages/room_lin_ke');

    const textarea = await screen.findByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '直聊人类不派活' } });
    expect(screen.queryByRole('button', { name: /发送并派活/ })).not.toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    expect(bodies[0]?.targets).toEqual([]);
  });
});
