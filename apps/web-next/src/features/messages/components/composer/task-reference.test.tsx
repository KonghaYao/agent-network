import { StrictMode, useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OutgoingMessage, ReplyTarget } from '../../lib/composer-draft';
import {
  readComposerDraft,
  resetComposerDrafts,
  writeComposerDraft,
} from '../../lib/composer-draft';
import type { TaskReference } from '../../lib/task-reference';
import type { ComposerReedit, PickableMember } from '../../hooks/use-composer';
import { Composer } from './composer';

const MEMBERS: readonly PickableMember[] = [
  { userId: 'self', displayName: '我', kind: 'human' },
  { userId: 'agent_peri', displayName: 'Peri', kind: 'agent' },
  { userId: 'human_lin', displayName: '林可', kind: 'human' },
];
const TASK: TaskReference = {
  taskId: 'task_test',
  title: '  检查\n 回归\t @Orion  ',
  status: 'running',
  assigneeUserId: 'agent_peri',
  assigneeDisplayName: 'Peri',
  sourceRoomId: 'room_test',
};
const REFERENCE_TEXT = '引用任务：检查 回归 ＠Orion · 进行中 · 负责人：Peri';
const REPLY: ReplyTarget = { id: 'msg_reply', senderDisplayName: '林可', body: '待回复' };

function Harness({
  task = TASK,
  reply = null,
  direct = false,
  onSend,
}: {
  readonly task?: TaskReference;
  readonly reply?: ReplyTarget | null;
  readonly direct?: boolean;
  readonly onSend: (outgoing: OutgoingMessage) => Promise<void>;
}) {
  const [pending, setPending] = useState<TaskReference | null>(null);
  const [replyTo, setReplyTo] = useState(reply);
  const [reedit, setReedit] = useState<ComposerReedit | null>(null);
  return (
    <>
      <button onClick={() => setPending({ ...task })}>引用任务</button>
      <button onClick={() => setPending({ ...task, taskId: 'task_other', title: '另一条任务' })}>
        引用另一条
      </button>
      <button onClick={() => setReedit({ body: '重新编辑的内容', nonce: 1 })}>重新编辑</button>
      <Composer
        roomId="room_test"
        members={MEMBERS}
        currentUserId="self"
        autoInvokeAgent={direct ? MEMBERS[1] : null}
        replyTo={replyTo}
        reedit={reedit}
        taskReference={pending}
        onConsumeTaskReference={() => setPending(null)}
        sending={false}
        onCancelReply={() => setReplyTo(null)}
        onSend={onSend}
      />
    </>
  );
}

function setup(options: Omit<Parameters<typeof Harness>[0], 'onSend'> = {}) {
  const onSend = vi.fn<(outgoing: OutgoingMessage) => Promise<void>>().mockResolvedValue(undefined);
  render(
    <StrictMode>
      <Harness {...options} onSend={onSend} />
    </StrictMode>,
  );
  const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '消息正文' });
  return { onSend, textarea };
}

function reference() {
  fireEvent.click(screen.getByRole('button', { name: '引用任务' }));
}

function send(textarea: HTMLTextAreaElement) {
  fireEvent.keyDown(textarea, { key: 'Enter' });
}

afterEach(() => resetComposerDrafts());

describe('Composer 任务引用', () => {
  it('插入规范化的单行引用，仅提醒 Agent，重复点击幂等并聚焦', async () => {
    const { onSend, textarea } = setup();
    fireEvent.change(textarea, { target: { value: '已有正文' } });
    reference();
    expect(textarea.value).toBe(`已有正文\n${REFERENCE_TEXT}\n@Peri `);
    expect(screen.getByText('提醒 Peri')).toBeInTheDocument();
    expect(screen.queryByText('派活 Peri')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(textarea).toHaveFocus();
    });
    reference();
    reference();
    expect(textarea.value).toBe(`已有正文\n${REFERENCE_TEXT}\n@Peri `);
    expect(screen.getAllByText('提醒 Peri')).toHaveLength(1);
    expect(onSend).not.toHaveBeenCalled();
    send(textarea);
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    const outgoing = onSend.mock.calls[0]?.[0];
    expect(outgoing?.targets).toEqual([
      { userId: 'agent_peri', displayName: 'Peri', kind: 'agent', mention: true, invoke: false },
    ]);
    expect(outgoing?.body).toContain(REFERENCE_TEXT);
    expect(outgoing?.replyToMessageId).toBeNull();
    expect(outgoing?.identity.key).toContain(REFERENCE_TEXT);
    await waitFor(() => {
      expect(screen.queryByTestId('reference-bar')).not.toBeInTheDocument();
    });
    expect(textarea.value).toBe('');
    expect(screen.queryByText('提醒 Peri')).not.toBeInTheDocument();
    reference();
    expect(textarea.value).toBe(`${REFERENCE_TEXT}\n@Peri `);
  });

  it('人类负责人同样仅提醒', async () => {
    const { onSend, textarea } = setup({
      task: { ...TASK, assigneeUserId: 'human_lin', assigneeDisplayName: '林可' },
    });
    reference();
    expect(textarea.value).toContain('@林可 ');
    send(textarea);
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect(onSend.mock.calls[0]?.[0].targets).toEqual([
      { userId: 'human_lin', displayName: '林可', kind: 'human', mention: true, invoke: false },
    ]);
  });

  it('负责人不在会话时跳过 @ 并提示', async () => {
    const { onSend, textarea } = setup({
      task: { ...TASK, assigneeUserId: 'absent', assigneeDisplayName: 'Orion' },
    });
    reference();
    expect(
      within(screen.getByTestId('reference-bar')).getByText('负责人不在本会话，未 @'),
    ).toBeInTheDocument();
    expect(textarea.value).not.toContain('@');
    expect(screen.queryByLabelText('已选择的提醒与派活目标')).not.toBeInTheDocument();
    send(textarea);
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect(onSend.mock.calls[0]?.[0].targets).toEqual([]);
  });

  it('取消只清理引用及其自动提醒，保留原有正文、reply 和草稿', async () => {
    writeComposerDraft('self', 'room_test', {
      body: '草稿 @林可 ',
      bodyFormat: 'markdown',
      replyTo: REPLY,
      identity: null,
      targets: [{ ...MEMBERS[2]!, mention: true, invoke: false }],
    });
    const { onSend, textarea } = setup({ reply: REPLY });
    reference();
    expect(screen.getByTestId('reply-bar')).toHaveTextContent('待回复');
    expect(readComposerDraft('self', 'room_test')?.body).toBe('草稿 @林可 ');
    fireEvent.click(screen.getByRole('button', { name: '取消任务引用' }));
    expect(textarea.value).toBe('草稿 @林可 ');
    expect(screen.queryByTestId('reference-bar')).not.toBeInTheDocument();
    expect(screen.getByText('提醒 林可')).toBeInTheDocument();
    expect(screen.queryByText('提醒 Peri')).not.toBeInTheDocument();
    expect(screen.getByTestId('reply-bar')).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
    reference();
    expect(textarea.value.match(/引用任务：/g)).toHaveLength(1);
    send(textarea);
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect(onSend.mock.calls[0]?.[0].replyToMessageId).toBe(REPLY.id);
  });

  it('引用另一任务时替换旧引用，不残留重复 @；reedit 仍替换正文', () => {
    const { textarea } = setup();
    fireEvent.change(textarea, { target: { value: '保留正文' } });
    reference();
    fireEvent.click(screen.getByRole('button', { name: '引用另一条' }));
    expect(textarea.value).toBe('保留正文\n引用任务：另一条任务 · 进行中 · 负责人：Peri\n@Peri ');
    expect(textarea.value.match(/@Peri/g)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '重新编辑' }));
    expect(textarea.value).toBe('重新编辑的内容');
    expect(screen.queryByTestId('reference-bar')).not.toBeInTheDocument();
    expect(screen.queryByText('提醒 Peri')).not.toBeInTheDocument();
  });

  it('发送失败保留引用，重试复用 identity', async () => {
    const onSend = vi
      .fn<(outgoing: OutgoingMessage) => Promise<void>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    render(<Harness onSend={onSend} />);
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '消息正文' });
    reference();
    send(textarea);
    await screen.findByTestId('composer-error');
    expect(screen.getByTestId('reference-bar')).toBeInTheDocument();
    expect(textarea.value).toContain(REFERENCE_TEXT);
    fireEvent.click(screen.getByRole('button', { name: '重试发送' }));
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(2);
    });
    expect(onSend.mock.calls[0]?.[0].identity).toEqual(onSend.mock.calls[1]?.[0].identity);
    await waitFor(() => {
      expect(screen.queryByTestId('reference-bar')).not.toBeInTheDocument();
    });
  });

  it('Agent 私聊中的任务引用也不会隐式派活', async () => {
    const { onSend, textarea } = setup({ direct: true });
    reference();
    send(textarea);
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect(onSend.mock.calls[0]?.[0].targets[0]).toMatchObject({ mention: true, invoke: false });
  });

  it('已有手动 @ 不重复插入，取消引用不删除原有目标', () => {
    writeComposerDraft('self', 'room_test', {
      body: '@Peri 请看',
      bodyFormat: 'markdown',
      replyTo: null,
      identity: null,
      targets: [{ ...MEMBERS[1]!, mention: true, invoke: true }],
    });
    const { textarea } = setup();
    reference();
    expect(textarea.value.match(/@Peri/g)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '取消任务引用' }));
    expect(textarea.value).toBe('@Peri 请看');
    expect(screen.getByText('提醒 Peri')).toBeInTheDocument();
    expect(screen.getByText('派活 Peri')).toBeInTheDocument();
  });
});
