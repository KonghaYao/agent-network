import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { getNetworkState } from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';
import { makeMessage, makePage } from '@/test/message-fixtures';
import { FakeEventSource } from '@/test/fake-event-source';
import { renderAtPath } from '@/test/render';
import { resetComposerDrafts } from '../lib/composer-draft';
import { RoomPage } from './room-page';

const virtualizerSpies = vi.hoisted(() => ({
  scrollToIndex: vi.fn(),
}));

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
      scrollToIndex: virtualizerSpies.scrollToIndex,
      scrollToEnd: () => undefined,
      isAtEnd: () => true,
      getDistanceFromEnd: () => 0,
    };
  },
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const TARGET_ID = 'msg_room_peri_close_120';

function renderRoom() {
  return renderAtPath(<RoomPage />, {
    path: '/messages/:roomId',
    initialEntry: '/messages/room_peri_close',
  });
}

async function findTargetRow(): Promise<HTMLElement> {
  return waitFor(() => {
    const row = document.querySelector<HTMLElement>(`[data-message-id="${TARGET_ID}"]`);
    expect(row).not.toBeNull();
    return row as HTMLElement;
  });
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  const row = await findTargetRow();
  await user.click(within(row).getByTestId(`message-menu-${TARGET_ID}`));
  return row;
}

beforeEach(() => {
  resetComposerDrafts();
  virtualizerSpies.scrollToIndex.mockClear();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('message pinning', () => {
  it('pins from the message menu, opens the pin list, and unpins', async () => {
    const user = userEvent.setup();
    renderRoom();

    const row = await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: '置顶消息' }));

    const bar = await screen.findByTestId('pinned-bar');
    expect(bar).toHaveTextContent('Peri');
    expect(within(row).getByLabelText('已置顶')).toBeInTheDocument();
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已置顶');

    await user.click(screen.getByTestId('pinned-open'));
    expect(await screen.findByTestId(`pinned-row-${TARGET_ID}`)).toBeInTheDocument();

    await user.click(screen.getByTestId(`pinned-unpin-${TARGET_ID}`));
    await waitFor(() => {
      expect(screen.queryByTestId('pinned-bar')).not.toBeInTheDocument();
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已取消置顶');
  });

  it('rolls back the optimistic pin when the server rejects it', async () => {
    server.use(
      http.post('*/api/network/messages/:messageId/pin', () =>
        HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: 'Only moderators can pin' } },
          { status: 403 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderRoom();

    const row = await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: '置顶消息' }));

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        expect.stringContaining('当前没有置顶权限'),
      );
    });
    expect(screen.queryByTestId('pinned-bar')).not.toBeInTheDocument();
    expect(within(row).queryByLabelText('已置顶')).not.toBeInTheDocument();
  });
});

describe('message recall', () => {
  it('turns the message into a tombstone and removes its pin', async () => {
    const user = userEvent.setup();
    renderRoom();

    await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: '置顶消息' }));
    await screen.findByTestId('pinned-bar');

    const row = await findTargetRow();
    await user.click(within(row).getByTestId(`message-menu-${TARGET_ID}`));
    await user.click(await screen.findByRole('menuitem', { name: '撤回' }));

    expect(await screen.findByText('撤回这条消息？')).toBeInTheDocument();
    await user.click(screen.getByTestId('recall-confirm'));

    await waitFor(() => {
      expect(within(row).getByTestId('message-tombstone')).toHaveTextContent('消息已撤回');
    });
    expect(screen.queryByTestId('pinned-bar')).not.toBeInTheDocument();
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('消息已撤回');
  });

  it('keeps the dialog open and reports a failed recall', async () => {
    server.use(
      http.post('*/api/network/messages/:messageId/recall', () =>
        HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: 'The recall window has expired' } },
          { status: 403 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderRoom();

    const row = await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: '撤回' }));
    await user.click(screen.getByTestId('recall-confirm'));

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        expect.stringContaining('已超过 120 秒撤回时限'),
      );
    });
    expect(screen.getByText('撤回这条消息？')).toBeInTheDocument();
    expect(within(row).queryByTestId('message-tombstone')).not.toBeInTheDocument();
  });
});

describe('dispatch receipts', () => {
  it('shows pending receipts after invoking an agent and updates from the room stream', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    FakeEventSource.reset();
    const user = userEvent.setup();
    renderRoom();

    await user.click(await screen.findByRole('button', { name: '请求 Agent 处理' }));
    const picker = await screen.findByRole('dialog', { name: '选择派活 Agent' });
    const firstOption = within(picker).getAllByRole('option')[0];
    if (firstOption === undefined) throw new Error('invoke picker has no agents');
    await user.click(firstOption);

    const textarea = screen.getByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '请 Peri 处理回执' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    const receipts = await screen.findByTestId('message-deliveries');
    expect(receipts).toHaveTextContent('Peri');
    expect(receipts).toHaveTextContent('等待处理');
    expect(receipts).not.toHaveTextContent('已读');

    // The sender's room stream carries delivery state changes without moving
    // rooms.head_seq; one event must move the chip to completed.
    const room = getNetworkState().rooms.find((item) => item.id === 'room_peri_close');
    const sent = getNetworkState().messages.get('room_peri_close')?.at(-1);
    const delivery = getNetworkState().deliveries.find((item) => item.sourceMessageId === sent?.id);
    expect(room).toBeDefined();
    expect(delivery).toBeDefined();
    await waitFor(() => {
      expect(FakeEventSource.instances).toHaveLength(1);
    });
    act(() => {
      FakeEventSource.instances[0]!.emit(
        'delivery.completed',
        {
          payload: {
            deliveryId: delivery?.id,
            messageId: sent?.id,
            recipientUserId: delivery?.recipientUserId,
            status: 'completed',
            previousStatus: 'pending',
            attempt: 1,
          },
        },
        '9',
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('message-deliveries')).toHaveTextContent('已完成');
    });
  });
});

describe('reply to an Agent', () => {
  it('prefills @name, registers invoke and renders the bounded quote', async () => {
    const agentMessage = makeMessage({
      id: 'msg_agent_reply',
      roomSeq: '2',
      senderUserId: 'agent_peri',
      senderDisplayName: 'Peri',
      senderKind: 'agent',
      body: '我已处理完',
      replyToMessageId: 'msg_older_context',
      rootId: 'msg_older_context',
      hop: 1,
      quote: {
        messageId: 'msg_older_context',
        senderUserId: 'user_lin_ke',
        senderDisplayName: '林可',
        senderKind: 'human',
        preview: '更早的引用摘要',
        createdAt: '2026-11-04T09:00:00.000Z',
      },
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([agentMessage], { watermark: '2' })),
      ),
    );
    const user = userEvent.setup();
    renderRoom();

    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-message-id="msg_agent_reply"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(within(row).getByTestId('reply-quote')).toHaveTextContent('林可：更早的引用摘要');
    expect(within(row).getByTestId('reply-quote')).toHaveTextContent('更早的引用摘要');
    expect(within(row).getByTestId('message-bubble')).not.toContainElement(
      within(row).getByTestId('reply-quote'),
    );

    await user.click(within(row).getByRole('button', { name: '回复 Peri' }));

    const textarea = screen.getByLabelText<HTMLTextAreaElement>('消息正文');
    expect(textarea.value).toBe('@Peri ');
    expect(screen.getByText('派活 Peri')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '移除派活 Peri' })).toBeInTheDocument();
  });
});

describe('reply jump', () => {
  it('jumps to a loaded original message when the quote is clicked', async () => {
    const original = makeMessage({
      id: 'msg_original',
      roomSeq: '1',
      senderUserId: 'user_lin_ke',
      senderDisplayName: '林可',
      body: '原始消息',
    });
    const reply = makeMessage({
      id: 'msg_reply',
      roomSeq: '2',
      senderUserId: 'agent_peri',
      senderDisplayName: 'Peri',
      body: '回复消息',
      replyToMessageId: 'msg_original',
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([original, reply], { watermark: '2' })),
      ),
    );
    const user = userEvent.setup();
    renderRoom();

    const replyRow = await waitFor(() => {
      const row = document.querySelector<HTMLElement>('[data-message-id="msg_reply"]');
      expect(row).not.toBeNull();
      return row as HTMLElement;
    });
    await user.click(within(replyRow).getByTestId('reply-quote'));

    await waitFor(() => {
      expect(virtualizerSpies.scrollToIndex).toHaveBeenCalled();
    });
  });

  it('reports when a quoted message is outside the readable history', async () => {
    const reply = makeMessage({
      id: 'msg_reply_missing',
      roomSeq: '2',
      senderUserId: 'agent_peri',
      senderDisplayName: 'Peri',
      body: '引用旧消息',
      replyToMessageId: 'msg_removed',
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([reply], { watermark: '2' })),
      ),
    );
    const user = userEvent.setup();
    renderRoom();

    const replyRow = await waitFor(() => {
      const row = document.querySelector<HTMLElement>('[data-message-id="msg_reply_missing"]');
      expect(row).not.toBeNull();
      return row as HTMLElement;
    });
    await user.click(within(replyRow).getByTestId('reply-quote'));

    expect(await screen.findByText('未找到目标消息，可能已超出可读历史')).toBeInTheDocument();
  });
});
