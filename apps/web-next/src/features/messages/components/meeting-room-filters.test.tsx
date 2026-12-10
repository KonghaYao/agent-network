import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import type { NetworkRoomSummary } from '@/lib/api/types';
import { mockMe, mockProjectsResponse, mockRooms } from '@/lib/mock/fixtures';
import { server } from '@/lib/mock/server';
import { renderAtPath } from '@/test/render';
import type { ShellData } from '@/features/shell/hooks/use-shell-data';
import { SidebarContent } from '@/features/shell/components/sidebar';
import { RoomList } from './room-list';

const meetingRoom: NetworkRoomSummary = {
  ...mockRooms[0]!,
  id: 'room_meeting_hidden',
  kind: 'meeting',
  title: '不应出现的会议房间',
  directPeer: null,
  meeting: {
    meetingId: 'meeting_active_peri',
    parentRoomId: 'room_peri_close',
    title: '不应出现的会议房间',
    status: 'active',
    endedAt: null,
    summaryStatus: 'pending',
  },
};

function sidebarData(): ShellData {
  const idle = {
    isPending: false,
    isError: false,
    isSuccess: true,
    error: null,
    refetch: vi.fn(),
  };
  return {
    me: { ...idle, data: mockMe },
    projects: { ...idle, data: mockProjectsResponse },
    rooms: { ...idle, data: { rooms: [...mockRooms, meetingRoom] } },
  } as unknown as ShellData;
}

describe('meeting room global entry defense', () => {
  it('does not render a meeting room in the conversation list', async () => {
    server.use(
      http.get('*/api/network/rooms', () =>
        HttpResponse.json({ rooms: [...mockRooms, meetingRoom] }),
      ),
    );
    renderAtPath(<RoomList />, { path: '/messages', initialEntry: '/messages' });

    expect(await screen.findByText('Peri 近端收口（非 V6）')).toBeInTheDocument();
    expect(screen.queryByText('不应出现的会议房间')).toBeNull();
  });

  it('does not render a meeting room in the sidebar', async () => {
    renderAtPath(
      <SidebarContent
        data={sidebarData()}
        onCreateProject={vi.fn()}
        onStartConversation={vi.fn()}
        onMarkRoomRead={vi.fn()}
        onLeaveRoom={vi.fn()}
      />,
      { path: '/', initialEntry: '/' },
    );

    await waitFor(() => {
      expect(screen.getByText('Peri 近端收口（非 V6）')).toBeInTheDocument();
    });
    expect(screen.queryByText('不应出现的会议房间')).toBeNull();
  });
});
