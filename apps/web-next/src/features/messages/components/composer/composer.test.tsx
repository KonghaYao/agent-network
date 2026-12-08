import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/types';
import type { PersonKind } from '@/lib/api/types';
import type { PickableMember } from '../../hooks/use-composer';
import type { OutgoingMessage, ReplyTarget } from '../../lib/composer-draft';
import {
  resetComposerDrafts,
  writeComposerDraft,
  type ComposerTarget,
} from '../../lib/composer-draft';
import { Composer } from './composer';

const MEMBERS: readonly { userId: string; displayName: string; kind: PersonKind }[] = [
  { userId: 'user_self', displayName: 'Grok Build', kind: 'human' },
  { userId: 'user_lin', displayName: '林可', kind: 'human' },
  { userId: 'agent_peri', displayName: 'Peri', kind: 'agent' },
  { userId: 'agent_orion', displayName: 'Orion', kind: 'agent' },
];

interface HarnessProps {
  readonly onSend: (outgoing: OutgoingMessage) => Promise<void>;
  readonly initialReplyTo?: ReplyTarget | null;
  readonly autoInvokeAgent?: PickableMember | null;
}

function Harness({ onSend, initialReplyTo = null, autoInvokeAgent = null }: HarnessProps) {
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(initialReplyTo);
  const [sending, setSending] = useState(false);

  return (
    <Composer
      roomId="room_test"
      members={MEMBERS}
      currentUserId="user_self"
      autoInvokeAgent={autoInvokeAgent}
      replyTo={replyTo}
      sending={sending}
      onCancelReply={() => {
        setReplyTo(null);
      }}
      onSend={async (outgoing) => {
        setSending(true);
        try {
          await onSend(outgoing);
        } finally {
          setSending(false);
        }
      }}
    />
  );
}

function renderComposer(
  options: {
    readonly onSend?: (outgoing: OutgoingMessage) => Promise<void>;
    readonly initialReplyTo?: ReplyTarget | null;
    readonly autoInvokeAgent?: PickableMember | null;
  } = {},
) {
  const onSend = vi.fn(options.onSend ?? ((_outgoing: OutgoingMessage) => Promise.resolve()));
  render(
    <Harness
      onSend={onSend}
      initialReplyTo={options.initialReplyTo ?? null}
      autoInvokeAgent={options.autoInvokeAgent ?? null}
    />,
  );
  const textarea = screen.getByLabelText<HTMLTextAreaElement>('消息正文');
  return { onSend, textarea };
}

function typeAndSend(textarea: HTMLTextAreaElement, body: string) {
  fireEvent.change(textarea, { target: { value: body } });
  fireEvent.keyDown(textarea, { key: 'Enter' });
}

afterEach(() => {
  resetComposerDrafts();
  vi.useRealTimers();
});

describe('Composer IME and keyboard', () => {
  it('sends on Enter with the server payload shape', async () => {
    const { onSend, textarea } = renderComposer();
    typeAndSend(textarea, '你好');

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.body).toBe('你好');
    expect(outgoing.bodyFormat).toBe('markdown');
    expect(outgoing.replyToMessageId).toBeNull();
    expect(outgoing.targets).toEqual([]);
    expect(outgoing.identity.clientMessageId).toMatch(/[0-9a-f-]{36}/);
    expect(outgoing.identity.requestId).toMatch(/[0-9a-f-]{36}/);
    await waitFor(() => {
      expect(textarea.value).toBe('');
    });
  });

  it('does not send while a composition is active or immediately after compositionend', async () => {
    const { onSend, textarea } = renderComposer();
    fireEvent.change(textarea, { target: { value: '你好' } });
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 70));
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
  });

  it('ignores Enter with keyCode 229 and Shift+Enter', () => {
    const { onSend, textarea } = renderComposer();
    fireEvent.change(textarea, { target: { value: '第一行' } });
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('prevents duplicate sends before the disabled state renders', async () => {
    const gate: { resolve: (() => void) | null } = { resolve: null };
    const { onSend, textarea } = renderComposer({
      onSend: () =>
        new Promise<void>((resolve) => {
          gate.resolve = resolve;
        }),
    });
    fireEvent.change(textarea, { target: { value: '只发一次' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
    gate.resolve?.();
    await waitFor(() => {
      expect(textarea.value).toBe('');
    });
  });
});

describe('Composer idempotent retry', () => {
  it('reuses the same ids when retrying the unchanged draft', async () => {
    let attempt = 0;
    const onSend = vi.fn((_outgoing: OutgoingMessage) => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(new ApiError(0, 'NETWORK_ERROR', 'offline'));
      }
      return Promise.resolve();
    });
    const { textarea } = renderComposer({ onSend });
    typeAndSend(textarea, '网络抖动');

    expect(await screen.findByRole('alert')).toHaveTextContent('网络连接失败');
    const first = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    fireEvent.click(screen.getByRole('button', { name: '重试发送' }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(2);
    });
    const second = onSend.mock.calls[1]?.[0] as OutgoingMessage;
    expect(second.identity).toEqual(first.identity);
    expect(second.body).toBe('网络抖动');
    await waitFor(() => {
      expect(textarea.value).toBe('');
    });
  });

  it('mints a new identity after the draft changes', async () => {
    const onSend = vi.fn((_outgoing: OutgoingMessage) =>
      Promise.reject(new ApiError(503, 'UNAVAILABLE', 'down')),
    );
    const { textarea } = renderComposer({ onSend });
    typeAndSend(textarea, '第一版');
    await screen.findByRole('alert');
    const first = onSend.mock.calls[0]?.[0] as OutgoingMessage;

    fireEvent.change(textarea, { target: { value: '第二版' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(2);
    });
    const second = onSend.mock.calls[1]?.[0] as OutgoingMessage;
    expect(second.identity.clientMessageId).not.toBe(first.identity.clientMessageId);
    expect(second.identity.requestId).not.toBe(first.identity.requestId);
  });

  it('blocks a restored draft that exceeds the invoke cap', () => {
    const nine: ComposerTarget[] = Array.from({ length: 9 }, (_, index) => ({
      userId: `agent_${String(index)}`,
      displayName: `Agent ${String(index)}`,
      kind: 'agent',
      mention: false,
      invoke: true,
    }));
    writeComposerDraft('room_test', {
      body: '派活',
      bodyFormat: 'markdown',
      targets: nine,
      replyTo: null,
      identity: null,
    });
    const { onSend, textarea } = renderComposer();

    expect(textarea.value).toBe('派活');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('最多派活给 8 个 Agent');
  });
});

describe('Composer mentions and invoke targets', () => {
  it('@-mentioning an Agent also dispatches work to it', async () => {
    const { onSend, textarea } = renderComposer();
    fireEvent.change(textarea, { target: { value: '@' } });

    expect(screen.getByRole('dialog', { name: '选择提醒成员' })).toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(textarea.value).toBe('@Peri ');
    });
    expect(screen.getByText('提醒 Peri')).toBeInTheDocument();
    expect(screen.getByText('派活 Peri')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /发送并派活/ })).toBeInTheDocument();

    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.targets).toEqual([
      {
        userId: 'agent_peri',
        displayName: 'Peri',
        kind: 'agent',
        mention: true,
        invoke: true,
      },
    ]);
  });

  it('keeps humans mention-only', async () => {
    const { onSend, textarea } = renderComposer();
    fireEvent.change(textarea, { target: { value: '@' } });

    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(textarea.value).toBe('@林可 ');
    });
    expect(screen.getByText('提醒 林可')).toBeInTheDocument();
    expect(screen.queryByText('派活 林可')).not.toBeInTheDocument();

    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.targets).toEqual([
      {
        userId: 'user_lin',
        displayName: '林可',
        kind: 'human',
        mention: true,
        invoke: false,
      },
    ]);
  });

  it('does not remove or duplicate an auto-invoked Agent in the invoke picker', async () => {
    const { onSend, textarea } = renderComposer();
    fireEvent.change(textarea, { target: { value: '@' } });
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(textarea.value).toBe('@Peri ');
    });

    fireEvent.click(screen.getByRole('button', { name: '请求 Agent 处理' }));
    fireEvent.keyDown(screen.getByLabelText('搜索派活 Agent'), { key: 'Enter' });

    expect(screen.getAllByText('派活 Peri')).toHaveLength(1);
    typeAndSend(textarea, `${textarea.value}看一下 #718`);

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.targets).toHaveLength(1);
    expect(outgoing.targets[0]).toMatchObject({
      userId: 'agent_peri',
      mention: true,
      invoke: true,
    });
  });

  it('blocks @-mentioning another Agent past the invoke cap', () => {
    const eight: ComposerTarget[] = Array.from({ length: 8 }, (_, index) => ({
      userId: `agent_${String(index)}`,
      displayName: `Agent ${String(index)}`,
      kind: 'agent',
      mention: false,
      invoke: true,
    }));
    writeComposerDraft('room_test', {
      body: '已经满员',
      bodyFormat: 'markdown',
      targets: eight,
      replyTo: null,
      identity: null,
    });
    const { onSend, textarea } = renderComposer();
    fireEvent.click(screen.getByRole('button', { name: '提醒成员' }));
    const search = screen.getByLabelText('搜索提醒成员');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(screen.getByRole('alert')).toHaveTextContent('最多派活给 8 个 Agent');
    expect(textarea.value).toBe('已经满员');
    expect(screen.queryByText('派活 Peri')).not.toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('only lists agents in the invoke picker and sends explicit invoke targets', async () => {
    const { onSend, textarea } = renderComposer();
    fireEvent.click(screen.getByRole('button', { name: '请求 Agent 处理' }));

    expect(screen.getByRole('dialog', { name: '选择派活 Agent' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /林可/ })).not.toBeInTheDocument();
    const search = screen.getByLabelText('搜索派活 Agent');
    fireEvent.keyDown(search, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByText('派活 Peri')).toBeInTheDocument();
    });
    expect(textarea.value).toBe('');

    fireEvent.change(textarea, { target: { value: '请处理 #719' } });
    expect(screen.getByRole('button', { name: /发送并派活/ })).toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.targets).toContainEqual({
      userId: 'agent_peri',
      displayName: 'Peri',
      kind: 'agent',
      mention: false,
      invoke: true,
    });
  });

  it('removes mention and invoke chips independently', () => {
    const { textarea } = renderComposer();
    fireEvent.change(textarea, { target: { value: '@' } });
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    fireEvent.click(screen.getByRole('button', { name: '请求 Agent 处理' }));
    fireEvent.keyDown(screen.getByLabelText('搜索派活 Agent'), { key: 'Enter' });

    expect(screen.getByRole('button', { name: '移除提醒 Peri' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '移除提醒 Peri' }));
    expect(screen.queryByRole('button', { name: '移除提醒 Peri' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '移除派活 Peri' })).toBeInTheDocument();
  });
});

describe('Composer direct chat auto-invoke', () => {
  const PERI_PEER: PickableMember = {
    userId: 'agent_peri',
    displayName: 'Peri',
    kind: 'agent',
  };

  it('dispatches work to a direct Agent peer without @ or 请求处理', async () => {
    const { onSend, textarea } = renderComposer({ autoInvokeAgent: PERI_PEER });
    fireEvent.change(textarea, { target: { value: '帮我看下 #718' } });
    expect(screen.getByRole('button', { name: /发送并派活/ })).toBeInTheDocument();

    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.targets).toEqual([
      {
        userId: 'agent_peri',
        displayName: 'Peri',
        kind: 'agent',
        mention: false,
        invoke: true,
      },
    ]);
  });

  it('does not dispatch work to a direct human peer', async () => {
    const { onSend, textarea } = renderComposer();
    fireEvent.change(textarea, { target: { value: '明天的评审几点？' } });
    expect(screen.queryByRole('button', { name: /发送并派活/ })).not.toBeInTheDocument();

    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.targets).toEqual([]);
  });

  it('dedupes the auto target with an explicit @mention', async () => {
    const { onSend, textarea } = renderComposer({ autoInvokeAgent: PERI_PEER });
    fireEvent.change(textarea, { target: { value: '@' } });
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(textarea.value).toBe('@Peri ');
    });

    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.targets).toEqual([
      {
        userId: 'agent_peri',
        displayName: 'Peri',
        kind: 'agent',
        mention: true,
        invoke: true,
      },
    ]);
  });
});

describe('Composer reply and drafts', () => {
  it('sends replyToMessageId and lets the user cancel the reply', async () => {
    const { onSend, textarea } = renderComposer({
      initialReplyTo: { id: 'msg_42', senderDisplayName: '林可', body: '原始消息' },
    });
    expect(screen.getByTestId('reply-bar')).toHaveTextContent('回复 林可');
    expect(screen.getByTestId('reply-bar')).toHaveTextContent('原始消息');

    fireEvent.click(screen.getByRole('button', { name: '取消回复' }));
    expect(screen.queryByTestId('reply-bar')).not.toBeInTheDocument();
    typeAndSend(textarea, '取消后的回复');
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.replyToMessageId).toBeNull();
  });

  it('sends the reply id when the reply bar stays open', async () => {
    const { onSend, textarea } = renderComposer({
      initialReplyTo: { id: 'msg_42', senderDisplayName: '林可', body: '原始消息' },
    });
    typeAndSend(textarea, '收到');
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.replyToMessageId).toBe('msg_42');
  });

  it('keeps drafts per room in memory across unmounts', () => {
    const onSend = vi.fn(() => Promise.resolve());
    const first = render(<Harness onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('消息正文'), {
      target: { value: '还没发出去的草稿' },
    });
    first.unmount();

    render(<Harness onSend={onSend} />);
    const restored = screen.getByLabelText<HTMLTextAreaElement>('消息正文');
    expect(restored.value).toBe('还没发出去的草稿');
  });
});
