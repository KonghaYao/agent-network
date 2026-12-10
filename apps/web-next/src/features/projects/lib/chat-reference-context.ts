import { createContext, useContext } from 'react';
import type { TaskView } from '@/lib/api/types';
import type { TaskReference } from '@/features/messages/lib/task-reference';

export interface PendingTaskReference {
  readonly task: TaskReference;
  readonly roomId: string;
}

interface ChatReferenceValue {
  readonly pendingTaskReference: PendingTaskReference | null;
  readonly referenceRoomId: string | null;
  readonly referenceTask: (task: TaskView) => void;
  readonly consumeTaskReference: (pending: PendingTaskReference) => void;
  readonly selectRoom: (roomId: string | null) => void;
}

export const ChatReferenceContext = createContext<ChatReferenceValue | null>(null);

export function useChatReference() {
  return useContext(ChatReferenceContext);
}
