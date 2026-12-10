import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { makeMessage } from '@/test/message-fixtures';
import type { TimelineMessageRow } from '../lib/timeline-rows';
import { MessageRow } from './message-row';

function renderSummaryRow(systemKind: 'meeting_summary' | null = 'meeting_summary') {
  const message = makeMessage({
    id: 'msg_meeting_summary',
    body: '会议已结束，结论见纪要。',
    senderDisplayName: '林可',
    systemKind,
    meetingId: 'meeting_archived_peri',
  });
  const row: TimelineMessageRow = {
    kind: 'message',
    key: message.id,
    message,
    replyTo: null,
    isOwn: false,
    continuation: false,
    showSender: true,
    showTime: true,
  };
  render(
    <MemoryRouter>
      <MessageRow
        row={row}
        highlighted={false}
        roomId="room_peri_close"
        currentUserId="user_grok_build"
        canPin={false}
        canRecall={() => false}
        canReply
        canForward
        recipientNames={new Map()}
        onReply={vi.fn()}
        onJumpToMessage={vi.fn()}
        onPin={vi.fn()}
        onUnpin={vi.fn()}
        onRecall={vi.fn()}
        onForward={vi.fn()}
        onReedit={vi.fn()}
        onCancelDelivery={vi.fn()}
        onRetryDelivery={vi.fn()}
        deliveryActionBusy={false}
      />
    </MemoryRouter>,
  );
  return message;
}

describe('MessageRow meeting summary', () => {
  it('renders the system card and links to the meeting page', async () => {
    const user = userEvent.setup();
    const message = renderSummaryRow();

    const card = screen.getByTestId('meeting-summary-message');
    expect(card).toHaveTextContent('会议纪要');
    expect(screen.getByText('会议已结束，结论见纪要。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看会议' })).toHaveAttribute(
      'href',
      '/meetings/meeting_archived_peri',
    );

    await user.click(screen.getByTestId(`message-menu-${message.id}`));
    expect(screen.getByTestId('message-action-copy')).toBeInTheDocument();
    expect(screen.queryByTestId('message-action-forward')).toBeNull();
    expect(screen.queryByTestId('message-action-reply')).toBeNull();
  });

  it('keeps ordinary messages on the normal body path', () => {
    renderSummaryRow(null);
    expect(screen.queryByTestId('meeting-summary-message')).toBeNull();
    expect(screen.getByText('会议已结束，结论见纪要。')).toBeInTheDocument();
  });
});
