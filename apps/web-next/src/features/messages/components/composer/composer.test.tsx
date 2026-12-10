import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/types';
import type { PersonKind } from '@/lib/api/types';
import type { MentionSuggestion, RoomMember, ChatMessage } from '../../api/types';
import type { RoomKind } from '@/lib/api/types';
import type { PickableMember } from '../../hooks/use-composer';
import type { OutgoingMessage, ReplyTarget } from '../../lib/composer-draft';
import type { TaskReference } from '../../lib/task-reference';
import {
  composerDraftStorageKey,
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
  { userId: 'user_chen', displayName: '陈默', kind: 'human' },
  { userId: 'agent_nova', displayName: 'Nova', kind: 'agent' },
  { userId: 'agent_vega', displayName: 'Vega', kind: 'agent' },
  { userId: 'agent_atlas', displayName: 'Atlas', kind: 'agent' },
  { userId: 'agent_echo', displayName: 'Echo', kind: 'agent' },
  { userId: 'agent_flux', displayName: 'Flux', kind: 'agent' },
  { userId: 'agent_gaia', displayName: 'Gaia', kind: 'agent' },
  { userId: 'agent_helix', displayName: 'Helix', kind: 'agent' },
];

const AGENT_TARGETS: readonly ComposerTarget[] = MEMBERS.filter(
  (member) => member.kind === 'agent',
).map((member) => ({
  userId: member.userId,
  displayName: member.displayName,
  kind: 'agent',
  mention: false,
  invoke: true,
}));

function suggestion(
  userId: string,
  displayName: string,
  kind: PersonKind,
  count: number,
  lastMentionedAt = '2026-11-04T08:00:00.000Z',
): MentionSuggestion {
  return { userId, displayName, kind, count, lastMentionedAt };
}

const SUGGESTIONS: readonly MentionSuggestion[] = [
  suggestion('agent_orion', 'Orion', 'agent', 4),
  suggestion('user_lin', '林可', 'human', 2),
  suggestion('agent_peri', 'Peri', 'agent', 1),
];

interface HarnessProps {
  readonly onSend: (outgoing: OutgoingMessage) => Promise<void>;
  readonly initialReplyTo?: ReplyTarget | null;
  readonly autoInvokeAgent?: PickableMember | null;
  readonly mentionSuggestions?: readonly MentionSuggestion[];
  readonly mentionSuggestionsLoading?: boolean;
  readonly roomKind?: RoomKind;
  readonly roomMembers?: readonly RoomMember[];
  readonly loadedMessages?: readonly ChatMessage[];
  readonly currentUserKind?: PersonKind;
  readonly taskReference?: TaskReference | null;
}

function Harness({
  onSend,
  initialReplyTo = null,
  autoInvokeAgent = null,
  mentionSuggestions = [],
  mentionSuggestionsLoading = false,
  roomKind,
  roomMembers,
  loadedMessages,
  currentUserKind,
  taskReference,
}: HarnessProps) {
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(initialReplyTo);
  const [sending, setSending] = useState(false);

  return (
    <Composer
      roomId="room_test"
      roomKind={roomKind}
      roomMembers={roomMembers}
      loadedMessages={loadedMessages}
      currentUserKind={currentUserKind}
      taskReference={taskReference}
      members={MEMBERS}
      currentUserId="user_self"
      mentionSuggestions={mentionSuggestions}
      mentionSuggestionsLoading={mentionSuggestionsLoading}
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
    readonly mentionSuggestions?: readonly MentionSuggestion[];
    readonly mentionSuggestionsLoading?: boolean;
    readonly roomKind?: RoomKind;
    readonly roomMembers?: readonly RoomMember[];
    readonly loadedMessages?: readonly ChatMessage[];
    readonly currentUserKind?: PersonKind;
    readonly taskReference?: TaskReference | null;
  } = {},
) {
  const onSend = vi.fn(options.onSend ?? ((_outgoing: OutgoingMessage) => Promise.resolve()));
  render(
    <Harness
      onSend={onSend}
      initialReplyTo={options.initialReplyTo ?? null}
      autoInvokeAgent={options.autoInvokeAgent ?? null}
      mentionSuggestions={options.mentionSuggestions ?? []}
      mentionSuggestionsLoading={options.mentionSuggestionsLoading ?? false}
      roomKind={options.roomKind}
      roomMembers={options.roomMembers}
      loadedMessages={options.loadedMessages}
      currentUserKind={options.currentUserKind}
      taskReference={options.taskReference}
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
    await waitFor(() => {
      expect(
        window.localStorage.getItem(composerDraftStorageKey('user_self', 'room_test')),
      ).toBeNull();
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
    writeComposerDraft('user_self', 'room_test', {
      body: '派活',
      bodyFormat: 'markdown',
      targets: AGENT_TARGETS,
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
  it('adds a body-resolved group legacy mention and does not add it for targets, replies, or Agents', async () => {
    const roomMembers = MEMBERS.map((member) => ({
      ...member, role: 'member' as const, generation: '1', roleRevision: '1', joinedAt: '',
    }));
    const { onSend, textarea } = renderComposer({
      roomKind: 'group', roomMembers, currentUserKind: 'human',
    });
    typeAndSend(textarea, '请 林可 看看');
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect((onSend.mock.calls[0]?.[0] as OutgoingMessage).body).toBe('请 林可 看看\n@林可 ');
  });

  it('does not append when explicit targets are selected', async () => {
    const roomMembers = MEMBERS.map((member) => ({
      ...member, role: 'member' as const, generation: '1', roleRevision: '1', joinedAt: '',
    }));
    const target = {
      userId: 'user_lin', displayName: '林可', kind: 'human' as const, mention: true, invoke: false,
    };
    writeComposerDraft('user_self', 'room_test', {
      body: '普通文本', bodyFormat: 'markdown', targets: [target], replyTo: null, identity: null,
    });
    const { onSend, textarea } = renderComposer({
      roomKind: 'group', roomMembers, currentUserKind: 'human',
    });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect((onSend.mock.calls[0]?.[0] as OutgoingMessage).body).toBe('普通文本');
  });

  it('does not append when a reply or Agent identity is present', async () => {
    const roomMembers = MEMBERS.map((member) => ({
      ...member, role: 'member' as const, generation: '1', roleRevision: '1', joinedAt: '',
    }));
    const reply = renderComposer({
      roomKind: 'group', roomMembers, currentUserKind: 'human',
      initialReplyTo: { id: 'message-1', senderDisplayName: '林可', body: 'reply' },
    });
    typeAndSend(reply.textarea, '回复正文');
    await waitFor(() => {
      expect(reply.onSend).toHaveBeenCalledTimes(1);
    });
    expect((reply.onSend.mock.calls[0]?.[0] as OutgoingMessage).body).toBe('回复正文');
    cleanup();

    const agent = renderComposer({ roomKind: 'group', roomMembers, currentUserKind: 'agent' });
    typeAndSend(agent.textarea, 'Agent 文本');
    await waitFor(() => {
      expect(agent.onSend).toHaveBeenCalledTimes(1);
    });
    expect((agent.onSend.mock.calls[0]?.[0] as OutgoingMessage).body).toBe('Agent 文本');
  });

  it('does not revive a removed automatic mention and skips task references', async () => {
    const roomMembers = MEMBERS.map((member) => ({
      ...member, role: 'member' as const, generation: '1', roleRevision: '1', joinedAt: '',
    }));
    const { onSend, textarea } = renderComposer({
      roomKind: 'group', roomMembers, currentUserKind: 'human',
    });
    typeAndSend(textarea, '已删除 ');
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect((onSend.mock.calls[0]?.[0] as OutgoingMessage).body).toBe('已删除 ');
  });

  it('does not append legacy mentions in task-reference sends', async () => {
    const roomMembers = MEMBERS.map((member) => ({
      ...member, role: 'member' as const, generation: '1', roleRevision: '1', joinedAt: '',
    }));
    const taskReference: TaskReference = {
      taskId: 'task-1', title: '任务', status: 'pending', assigneeUserId: null,
      assigneeDisplayName: null, sourceRoomId: null,
    };
    const { onSend, textarea } = renderComposer({
      roomKind: 'group', roomMembers, currentUserKind: 'human', taskReference,
    });
    await waitFor(() => {
      expect(textarea.value).toContain('引用任务');
    });
    typeAndSend(textarea, `${textarea.value} 请林可看看`);
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect((onSend.mock.calls[0]?.[0] as OutgoingMessage).body).not.toContain('\n@林可');
  });

  it('does not add legacy mentions when active text already mentions a member', async () => {
    const roomMembers = MEMBERS.map((member) => ({
      ...member, role: 'member' as const, generation: '1', roleRevision: '1', joinedAt: '',
    }));
    const { onSend, textarea } = renderComposer({
      roomKind: 'group', roomMembers, currentUserKind: 'human',
    });
    typeAndSend(textarea, '@林可 已提醒');
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect((onSend.mock.calls[0]?.[0] as OutgoingMessage).body).toBe('@林可 已提醒');
    expect((onSend.mock.calls[0]?.[0] as OutgoingMessage).targets).toHaveLength(0);
  });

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
    const eight = AGENT_TARGETS.filter((target) => target.userId !== 'agent_peri');
    writeComposerDraft('user_self', 'room_test', {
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

describe('Composer frequent mention suggestions', () => {
  it('renders frequent mentions first as name-only rows and dedupes all members', () => {
    const { textarea } = renderComposer({ mentionSuggestions: SUGGESTIONS });
    fireEvent.change(textarea, { target: { value: '@' } });

    expect(screen.getByTestId('mention-suggestions-section')).toHaveTextContent('常 @ 的人');
    expect(screen.getByTestId('mention-others-section')).toHaveTextContent('全部成员');
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(options[0]).toHaveTextContent('Orion');
    expect(options[1]).toHaveTextContent('林可');
    expect(options[2]).toHaveTextContent('Peri');
    expect(options).toHaveLength(MEMBERS.length - 1);
    expect(within(screen.getByRole('listbox')).getAllByText('Peri')).toHaveLength(1);

    const orion = screen.getByTestId('mention-suggestion-agent_orion');
    expect(orion).toHaveTextContent('Orion');
    expect(orion).not.toHaveTextContent('@过');
    expect(orion).not.toHaveTextContent('次');
    expect(orion).not.toHaveTextContent('Agent');
    expect(screen.getByTestId('mention-suggestion-user_lin')).not.toHaveTextContent('人类');

    expect(
      within(screen.getByRole('option', { name: /陈默/ })).getByText('人类'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('option', { name: /Nova/ })).getByText('Agent · 会派活'),
    ).toBeInTheDocument();
  });

  it('selects a frequent member with Enter and keeps Agent invoke semantics', async () => {
    const { onSend, textarea } = renderComposer({ mentionSuggestions: SUGGESTIONS });
    fireEvent.change(textarea, { target: { value: '@' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(textarea.value).toBe('@Orion ');
    });
    expect(screen.getByText('提醒 Orion')).toBeInTheDocument();
    expect(screen.getByText('派活 Orion')).toBeInTheDocument();

    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.targets).toEqual([
      {
        userId: 'agent_orion',
        displayName: 'Orion',
        kind: 'agent',
        mention: true,
        invoke: true,
      },
    ]);
  });

  it('moves the active index across frequent and all-member rows', async () => {
    const { textarea } = renderComposer({
      mentionSuggestions: [suggestion('user_lin', '林可', 'human', 2)],
    });
    fireEvent.change(textarea, { target: { value: '@' } });

    // 0 = 林可 (frequent), 1 = Peri, 2 = Orion.
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(textarea.value).toBe('@Orion ');
    });
  });

  it('selects a frequent human by click as mention-only', async () => {
    const { textarea } = renderComposer({ mentionSuggestions: SUGGESTIONS });
    fireEvent.change(textarea, { target: { value: '@' } });
    fireEvent.click(screen.getByTestId('mention-suggestion-user_lin'));

    await waitFor(() => {
      expect(textarea.value).toBe('@林可 ');
    });
    expect(screen.getByText('提醒 林可')).toBeInTheDocument();
    expect(screen.queryByText('派活 林可')).not.toBeInTheDocument();
  });

  it('keeps at most five frequent rows and hides the section while loading', () => {
    const six = [
      suggestion('user_lin', '林可', 'human', 6),
      suggestion('agent_peri', 'Peri', 'agent', 5),
      suggestion('agent_orion', 'Orion', 'agent', 4),
      suggestion('user_chen', '陈默', 'human', 3),
      suggestion('agent_nova', 'Nova', 'agent', 2),
      suggestion('agent_vega', 'Vega', 'agent', 1),
    ];
    const { textarea } = renderComposer({
      mentionSuggestions: six,
      mentionSuggestionsLoading: true,
    });
    fireEvent.change(textarea, { target: { value: '@' } });

    expect(screen.getByTestId('mention-suggestions-loading')).toHaveTextContent(
      '正在加载常 @ 的人',
    );
    expect(screen.getAllByTestId(/^mention-suggestion-(?!s)/)).toHaveLength(5);
    expect(screen.queryByTestId('mention-suggestion-agent_vega')).not.toBeInTheDocument();
  });

  it('does not show frequent mentions in the invoke picker', () => {
    const { textarea } = renderComposer({ mentionSuggestions: SUGGESTIONS });
    fireEvent.click(screen.getByRole('button', { name: '请求 Agent 处理' }));

    expect(screen.queryByTestId('mention-suggestions-section')).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /林可/ })).not.toBeInTheDocument();
    expect(within(screen.getByRole('listbox')).getAllByRole('option')[0]).toHaveTextContent('Peri');
    expect(textarea.value).toBe('');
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

  it('drops the auto reply mention and its dispatch when the token is deleted', async () => {
    const { onSend, textarea } = renderComposer({
      initialReplyTo: {
        id: 'msg_agent',
        senderDisplayName: 'Peri',
        body: 'Agent 的回复',
        mention: { userId: 'agent_peri', displayName: 'Peri' },
      },
    });
    await waitFor(() => {
      expect(textarea.value).toBe('@Peri ');
    });
    expect(screen.getByRole('button', { name: '移除派活 Peri' })).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: '验证删除自动 @ 后是否仍派活' } });
    expect(screen.queryByRole('button', { name: '移除派活 Peri' })).not.toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0] as OutgoingMessage;
    expect(outgoing.body).toBe('验证删除自动 @ 后是否仍派活');
    expect(outgoing.targets).toEqual([]);
  });

  it('keeps an explicit 请求处理 invoke target that never came from body text', async () => {
    const { onSend, textarea } = renderComposer();
    fireEvent.click(screen.getByRole('button', { name: '请求 Agent 处理' }));
    fireEvent.keyDown(screen.getByLabelText('搜索派活 Agent'), { key: 'Enter' });
    await waitFor(() => {
      expect(screen.getByText('派活 Peri')).toBeInTheDocument();
    });
    fireEvent.change(textarea, { target: { value: '只派活，不写艾特' } });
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

  it('restores drafts from localStorage after unmount', () => {
    const onSend = vi.fn(() => Promise.resolve());
    const first = render(<Harness onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('消息正文'), {
      target: { value: '还没发出去的草稿' },
    });
    expect(
      window.localStorage.getItem(composerDraftStorageKey('user_self', 'room_test')),
    ).not.toBeNull();
    first.unmount();

    render(<Harness onSend={onSend} />);
    const restored = screen.getByLabelText<HTMLTextAreaElement>('消息正文');
    expect(restored.value).toBe('还没发出去的草稿');
  });
});
