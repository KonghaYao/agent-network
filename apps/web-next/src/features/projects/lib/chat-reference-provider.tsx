import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import type { TaskView } from '@/lib/api/types';
import { ChatReferenceContext, type PendingTaskReference } from './chat-reference-context';

export function ChatReferenceProvider({
  children,
  onReference,
}: {
  readonly children: ReactNode;
  readonly onReference: () => void;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [pendingTaskReference, setPending] = useState<PendingTaskReference | null>(null);
  const [referenceRoomId, setReferenceRoomId] = useState<string | null>(null);
  const roomParam = searchParams.get('room');

  const applyRoom = useCallback(
    (roomId: string | null) => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (roomId === null || roomId.length === 0) next.delete('room');
          else next.set('room', roomId);
          next.delete('message');
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const selectRoom = useCallback(
    (roomId: string | null) => {
      setPending(null);
      applyRoom(roomId);
    },
    [applyRoom],
  );

  const referenceTask = useCallback(
    (task: TaskView) => {
      const roomId =
        task.sourceHidden !== true && task.sourceRoomId !== null
          ? task.sourceRoomId
          : roomParam === 'coordinator'
            ? null
            : roomParam;
      if (roomId === null || roomId.length === 0) {
        toast.error('请先选择一个会话');
        return;
      }
      setPending({
        roomId,
        task: {
          taskId: task.id,
          title: task.title,
          status: task.status,
          assigneeUserId: task.assigneeUserId,
          assigneeDisplayName: task.assigneeDisplayName,
          sourceRoomId: task.sourceHidden === true ? null : task.sourceRoomId,
        },
      });
      setReferenceRoomId(roomId);
      applyRoom(roomId);
      onReference();
    },
    [applyRoom, onReference, roomParam],
  );

  const consumeTaskReference = useCallback((pending: PendingTaskReference) => {
    setPending((current) => (current === pending ? null : current));
  }, []);

  const value = useMemo(
    () => ({
      pendingTaskReference,
      referenceRoomId,
      referenceTask,
      consumeTaskReference,
      selectRoom,
    }),
    [pendingTaskReference, referenceRoomId, referenceTask, consumeTaskReference, selectRoom],
  );

  return <ChatReferenceContext.Provider value={value}>{children}</ChatReferenceContext.Provider>;
}
