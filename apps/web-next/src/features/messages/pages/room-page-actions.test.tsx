import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { getNetworkState, getRoomDetail } from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';
import { makeMessage, makePage } from '@/test/message-fixtures';
import { renderAtPath } from '@/test/render';
import { resetComposerDrafts } from '../lib/composer-draft';
import { rememberRecalledDraft, resetRecalledDrafts } from '../lib/recalled-drafts';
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

const CURRENT_USER = 'user_grok_build';
const ROOM_ID = 'room_peri_close';

function renderRoom() {
  return renderAtPath(<RoomPage />, {
    path: '/messages/:roomId',
    initialEntry: `/messages/${ROOM_ID}`,
  });
}

async function findRow(messageId: string): Promise<HTMLElement> {
  return waitFor(() => {
    const row = document.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
    expect(row).not.toBeNull();
    return row as HTMLElement;
  });
}

function stubClipboard() {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

beforeEach(() => {
  resetComposerDrafts();
  resetRecalledDrafts();
  virtualizerSpies.scrollToIndex.mockClear();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('quote card', () => {
  it('renders outside the bubble with 我： and a 120-character preview', async () => {
    const parent = makeMessage({
      id: 'msg_own_parent',
      roomSeq: '1',
      senderUserId: CURRENT_USER,
      senderDisplayName: 'Grok Build',
      body: '长'.repeat(180),
    });
    const reply = makeMessage({
      id: 'msg_quote_reply',
      roomSeq: '2',
      senderUserId: 'user_lin',
      senderDisplayName: '林可',
      body: '收到',
      replyToMessageId: parent.id,
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([parent, reply], { watermark: '2' })),
      ),
    );
    renderRoom();

    const row = await findRow(reply.id);
    const quote = within(row).getByTestId('reply-quote');
    expect(quote).toHaveTextContent('我：');
    expect(quote.textContent).toContain('长'.repeat(120));
    expect(quote.textContent).not.toContain('长'.repeat(121));
    expect(quote.className).toContain('min-w-0');
    expect(quote.querySelector('.truncate')).not.toBeNull();
    expect(within(row).getByTestId('message-bubble')).not.toContainElement(quote);
    expect(quote.getAttribute('data-quote-state')).toBe('loaded');
  });

  it('renders an attachment summary for a file-only parent', async () => {
    const parent = makeMessage({
      id: 'msg_file_parent',
      roomSeq: '1',
      senderUserId: 'user_lin',
      senderDisplayName: '林可',
      body: '',
      attachments: [
        {
          fileRefId: 'ref_a',
          fileId: 'file_a',
          versionId: 'version_a',
          versionSeq: 1,
          name: '验收截图.png',
          mimeType: 'image/png',
          sizeBytes: 100,
          hash: 'h',
          authorUserId: 'user_lin',
          authorName: '林可',
          createdAt: '2026-11-04T10:00:00.000Z',
        },
      ],
    });
    const reply = makeMessage({
      id: 'msg_file_reply',
      roomSeq: '2',
      body: '看到了',
      replyToMessageId: parent.id,
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([parent, reply], { watermark: '2' })),
      ),
    );
    renderRoom();

    const row = await findRow(reply.id);
    expect(within(row).getByTestId('reply-quote')).toHaveTextContent('林可：[图片] 验收截图.png');
  });

  it('renders recalled and bounded parents without going blank', async () => {
    const recalled = makeMessage({
      id: 'msg_recalled_parent',
      roomSeq: '1',
      senderUserId: 'user_lin',
      senderDisplayName: '林可',
      tombstone: true,
      body: '',
    });
    const bounded = makeMessage({
      id: 'msg_bounded_reply',
      roomSeq: '3',
      body: '引用未加载消息',
      replyToMessageId: 'msg_outside_window',
      quote: {
        messageId: 'msg_outside_window',
        senderUserId: 'agent_peri',
        senderDisplayName: 'Peri',
        senderKind: 'agent',
        preview: '服务端有界摘要',
        createdAt: '2026-11-04T08:00:00.000Z',
      },
    });
    const recalledReply = makeMessage({
      id: 'msg_recalled_reply',
      roomSeq: '2',
      body: '引用已撤回消息',
      replyToMessageId: recalled.id,
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([recalled, recalledReply, bounded], { watermark: '3' })),
      ),
    );
    renderRoom();

    const recalledRow = await findRow(recalledReply.id);
    expect(within(recalledRow).getByTestId('reply-quote')).toHaveTextContent('林可：此消息已撤回');
    const boundedRow = await findRow(bounded.id);
    const boundedQuote = within(boundedRow).getByTestId('reply-quote');
    expect(boundedQuote).toHaveTextContent('Peri：服务端有界摘要');
    expect(boundedQuote.getAttribute('data-quote-state')).toBe('bounded');
  });
});

describe('message action menu', () => {
  it('opens for an ordinary member’s old message and copies the full body', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    const message = makeMessage({
      id: 'msg_old_member',
      roomSeq: '1',
      senderUserId: 'user_lin',
      senderDisplayName: '林可',
      body: '很早以前的一条完整正文，普通成员发送。',
      createdAt: '2025-01-02T03:04:05.000Z',
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([message], { watermark: '1' })),
      ),
    );
    renderRoom();

    const row = await findRow(message.id);
    await user.click(within(row).getByTestId(`message-menu-${message.id}`));
    await user.click(await screen.findByTestId('message-action-copy'));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(message.body);
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已复制');
  });

  it('opens the same menu from a right click', async () => {
    const message = makeMessage({
      id: 'msg_context_menu',
      roomSeq: '1',
      senderUserId: 'user_lin',
      senderDisplayName: '林可',
      body: '右键菜单',
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([message], { watermark: '1' })),
      ),
    );
    renderRoom();

    const row = await findRow(message.id);
    fireEvent.contextMenu(within(row).getByTestId('message-bubble'));
    expect(await screen.findByTestId('message-action-copy')).toBeInTheDocument();
    expect(screen.getByTestId('message-action-forward')).toBeInTheDocument();
    expect(screen.getByTestId('message-action-reply')).toBeInTheDocument();
  });
});

describe('forwarding', () => {
  it('sends the text and quote summary to the selected room without attachments', async () => {
    const message = makeMessage({
      id: 'msg_forward_source',
      roomSeq: '1',
      senderUserId: 'user_lin',
      senderDisplayName: '林可',
      body: '需要转发的正文',
      attachments: [
        {
          fileRefId: 'ref_fwd',
          fileId: 'file_fwd',
          versionId: 'version_fwd',
          versionSeq: 1,
          name: '流程图.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 100,
          hash: 'h',
          authorUserId: 'user_lin',
          authorName: '林可',
          createdAt: '2026-11-04T10:00:00.000Z',
        },
      ],
      quote: {
        messageId: 'msg_forward_parent',
        senderUserId: 'agent_peri',
        senderDisplayName: 'Peri',
        senderKind: 'agent',
        preview: '上游结论',
        createdAt: '2026-11-04T09:00:00.000Z',
      },
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([message], { watermark: '1' })),
      ),
    );
    const user = userEvent.setup();
    renderRoom();

    const row = await findRow(message.id);
    await user.click(within(row).getByTestId(`message-menu-${message.id}`));
    await user.click(await screen.findByTestId('message-action-forward'));

    expect(await screen.findByTestId('forward-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('forward-attachment-notice')).toHaveTextContent('只转发文本');
    await user.type(screen.getByLabelText('搜索转发目标会话'), 'WebNext');
    await user.click(await screen.findByTestId('forward-room-room_web_next'));
    await user.type(screen.getByTestId('forward-note'), '请参考');
    await user.click(screen.getByTestId('forward-submit'));

    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已转发到 WebNext 前端重写');
    });
    await waitFor(() => {
      expect(screen.queryByTestId('forward-dialog')).not.toBeInTheDocument();
    });

    const forwarded = getNetworkState().messages.get('room_web_next')?.at(-1);
    expect(forwarded?.body).toContain('请参考');
    expect(forwarded?.body).toContain('【转发消息】林可：');
    expect(forwarded?.body).toContain('需要转发的正文');
    expect(forwarded?.body).toContain('> 引用 Peri：上游结论');
    expect(forwarded?.body).toContain('附件未转发');
    expect(forwarded?.attachments).toEqual([]);
    expect(forwarded?.targets).toEqual([]);
  });

  it('keeps the dialog open and shows a permission error', async () => {
    const message = makeMessage({
      id: 'msg_forward_denied',
      roomSeq: '1',
      senderUserId: 'user_lin',
      senderDisplayName: '林可',
      body: '无权限转发目标',
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([message], { watermark: '1' })),
      ),
      http.post('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(
          {
            error: { code: 'FORBIDDEN', message: 'Only owners and admins can send in this group' },
          },
          { status: 403 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderRoom();

    const row = await findRow(message.id);
    await user.click(within(row).getByTestId(`message-menu-${message.id}`));
    await user.click(await screen.findByTestId('message-action-forward'));
    await user.click(await screen.findByTestId('forward-room-room_web_next'));
    await user.click(screen.getByTestId('forward-submit'));

    expect(await screen.findByTestId('forward-error')).toHaveTextContent('你当前没有发言权限');
    expect(screen.getByTestId('forward-dialog')).toBeInTheDocument();
  });
});

describe('recall re-edit', () => {
  it('restores a locally cached body into the composer', async () => {
    rememberRecalledDraft(CURRENT_USER, 'msg_recalled_own', '撤回前的原始正文');
    const recalled = makeMessage({
      id: 'msg_recalled_own',
      roomSeq: '1',
      senderUserId: CURRENT_USER,
      senderDisplayName: 'Grok Build',
      tombstone: true,
      body: '',
      createdAt: '2026-11-04T10:00:00.000Z',
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([recalled], { watermark: '1' })),
      ),
    );
    const user = userEvent.setup();
    renderRoom();

    const row = await findRow(recalled.id);
    await user.click(within(row).getByTestId(`message-menu-${recalled.id}`));
    await user.click(await screen.findByTestId('message-action-reedit'));

    const textarea = screen.getByLabelText<HTMLTextAreaElement>('消息正文');
    expect(textarea.value).toBe('撤回前的原始正文');
  });

  it('does not show re-edit without a local body cache', async () => {
    const recalled = makeMessage({
      id: 'msg_recalled_without_cache',
      roomSeq: '1',
      senderUserId: CURRENT_USER,
      senderDisplayName: 'Grok Build',
      tombstone: true,
      body: '',
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([recalled], { watermark: '1' })),
      ),
    );
    renderRoom();

    const row = await findRow(recalled.id);
    expect(within(row).queryByTestId(`message-menu-${recalled.id}`)).not.toBeInTheDocument();
    expect(within(row).queryByTestId('message-action-reedit')).not.toBeInTheDocument();
  });
});

describe('read-only rooms', () => {
  it('hides reply entry points but keeps copy and forward for plain members', async () => {
    const detail = getRoomDetail(ROOM_ID);
    if (detail === null) throw new Error('mock room missing');
    server.use(
      http.get('*/api/network/rooms/:roomId', () =>
        HttpResponse.json({
          room: {
            ...detail,
            members: detail.members.map((member) =>
              member.userId === CURRENT_USER ? { ...member, role: 'member' } : member,
            ),
            policies: { ...detail.policies, memberMessage: 'owner_admin' },
          },
        }),
      ),
    );
    const message = makeMessage({
      id: 'msg_read_only',
      roomSeq: '1',
      senderUserId: 'user_lin',
      senderDisplayName: '林可',
      body: '只读群里的消息',
    });
    server.use(
      http.get('*/api/network/rooms/:roomId/messages', () =>
        HttpResponse.json(makePage([message], { watermark: '1' })),
      ),
    );
    const user = userEvent.setup();
    renderRoom();

    const row = await findRow(message.id);
    expect(within(row).queryByRole('button', { name: /^回复 / })).not.toBeInTheDocument();
    await user.click(within(row).getByTestId(`message-menu-${message.id}`));
    expect(await screen.findByTestId('message-action-copy')).toBeInTheDocument();
    expect(screen.getByTestId('message-action-forward')).toBeInTheDocument();
    expect(screen.queryByTestId('message-action-reply')).not.toBeInTheDocument();
  });
});
