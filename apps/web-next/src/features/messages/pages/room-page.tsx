import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { meQueryOptions } from '@/features/auth/api';
import { ChatPane } from '../components/chat-pane';
import { ChatErrorState } from '../components/chat-states';

const MAX_ROOM_ID_LENGTH = 128;

export function RoomPage() {
  const { roomId } = useParams<{ roomId: string }>();
  const me = useQuery(meQueryOptions);
  const currentUserId = me.data?.user.id ?? '';

  if (roomId === undefined || roomId.trim().length === 0 || roomId.length > MAX_ROOM_ID_LENGTH) {
    return (
      <ChatErrorState
        title="会话地址无效"
        description="该地址不是有效的会话标识，请从会话列表重新选择。"
      />
    );
  }

  return (
    <ChatPane
      key={roomId}
      roomId={roomId}
      currentUserId={currentUserId}
      currentUserName={me.data?.user.displayName ?? '我'}
    />
  );
}
