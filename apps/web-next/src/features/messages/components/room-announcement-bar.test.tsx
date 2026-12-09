import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderAtPath } from '@/test/render';
import { RoomAnnouncementBar } from './room-announcement-bar';

function renderBar(body: string) {
  return renderAtPath(<RoomAnnouncementBar body={body} />, {
    path: '*',
    initialEntry: '/messages/room_web_next',
  });
}

describe('room announcement bar', () => {
  it('renders nothing when there is no announcement', () => {
    renderBar('   ');
    expect(screen.queryByTestId('room-announcement')).not.toBeInTheDocument();
  });

  it('shows the announcement body as room metadata', () => {
    renderBar('周五 18:00 发布，请提前完成自测。');
    const note = screen.getByTestId('room-announcement');
    expect(note).toHaveTextContent('周五 18:00 发布，请提前完成自测。');
    expect(note).toHaveAttribute('role', 'note');
  });

  it('collapses long announcements and expands on demand', async () => {
    const long = `${'公告内容'.repeat(40)}结尾`;
    const user = userEvent.setup();
    renderBar(long);
    const note = screen.getByTestId('room-announcement');
    expect(note).not.toHaveTextContent('结尾');
    await user.click(screen.getByRole('button', { name: /展开/ }));
    expect(note).toHaveTextContent('结尾');
  });
});
