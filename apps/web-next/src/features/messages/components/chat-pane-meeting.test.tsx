import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endMockMeeting } from '@/lib/mock/network-state';
import { FakeEventSource } from '@/test/fake-event-source';
import { renderAtPath } from '@/test/render';
import { ChatPane } from './chat-pane';
import { resetComposerDrafts, writeComposerDraft } from '../lib/composer-draft';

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

function renderMeetingRoom() {
  return renderAtPath(
    <ChatPane
      roomId="room_meeting_active_peri"
      currentUserId="user_grok_build"
      currentUserName="Grok Build"
    />,
    { path: '/messages/:roomId', initialEntry: '/messages/room_meeting_active_peri' },
  );
}

describe('ChatPane meeting mode', () => {
  beforeEach(() => {
    vi.stubGlobal('EventSource', FakeEventSource);
    FakeEventSource.reset();
  });

  afterEach(() => {
    resetComposerDrafts();
    vi.unstubAllGlobals();
  });

  it('defaults invoke targets to every active Agent and lets the user remove them', async () => {
    const user = userEvent.setup();
    renderMeetingRoom();

    expect(await screen.findByTestId('composer')).toBeInTheDocument();
    expect(await screen.findByLabelText('移除派活 Peri')).toBeInTheDocument();
    expect(screen.getByLabelText('移除派活 Orion')).toBeInTheDocument();
    expect(screen.queryByLabelText('移除派活 Grok Build')).toBeNull();
    expect(screen.queryByTestId('attachment-pick')).toBeNull();
    expect(screen.queryByTestId('attachment-input')).toBeNull();

    await user.click(screen.getByLabelText('移除派活 Peri'));
    await waitFor(() => {
      expect(screen.queryByLabelText('移除派活 Peri')).toBeNull();
    });
    expect(screen.getByLabelText('移除派活 Orion')).toBeInTheDocument();
  });

  it('does not overwrite an existing draft or its manual targets', async () => {
    writeComposerDraft('user_grok_build', 'room_meeting_active_peri', {
      body: '保留我的会议草稿',
      bodyFormat: 'markdown',
      targets: [
        {
          userId: 'agent_orion',
          displayName: 'Orion',
          kind: 'agent',
          mention: false,
          invoke: true,
        },
      ],
      replyTo: null,
      identity: null,
    });
    renderMeetingRoom();

    const textarea = await screen.findByLabelText('消息正文');
    expect(textarea).toHaveValue('保留我的会议草稿');
    expect(screen.getByLabelText('移除派活 Orion')).toBeInTheDocument();
    expect(screen.queryByLabelText('移除派活 Peri')).toBeNull();
  });

  it('switches to read-only and refetches when sending returns MEETING_ARCHIVED', async () => {
    renderMeetingRoom();
    const textarea = await screen.findByLabelText('消息正文');

    const ended = endMockMeeting('meeting_active_peri');
    expect(ended.kind).toBe('ok');

    fireEvent.change(textarea, { target: { value: '会议结束后发送' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(await screen.findByTestId('meeting-archived-banner')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId('composer')).toBeNull();
    });
    expect(screen.getByTestId('meeting-summary-card')).toBeInTheDocument();
  });
});
