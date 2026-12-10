export const queryKeys = {
  auth: {
    all: ['auth'] as const,
    me: () => [...queryKeys.auth.all, 'me'] as const,
  },
  projects: {
    all: ['projects'] as const,
    list: () => [...queryKeys.projects.all, 'list'] as const,
    detail: (projectId: string) => [...queryKeys.projects.all, 'detail', projectId] as const,
    invitations: (projectId: string) =>
      [...queryKeys.projects.all, 'invitations', projectId] as const,
    activity: (projectId: string, limit: number, taskId: string | null = null) =>
      [...queryKeys.projects.all, 'activity', projectId, limit, taskId] as const,
  },
  tasks: {
    all: ['tasks'] as const,
    project: (projectId: string) => [...queryKeys.tasks.all, 'project', projectId] as const,
    detail: (taskId: string) => [...queryKeys.tasks.all, 'detail', taskId] as const,
    my: (filter: string, status: string | null = null) =>
      [...queryKeys.tasks.all, 'my', filter, status] as const,
    deliveries: () => [...queryKeys.tasks.all, 'deliveries'] as const,
  },
  library: {
    all: ['library'] as const,
    entries: (projectId: string, path: string, limit: number) =>
      [...queryKeys.library.all, 'entries', projectId, path, limit] as const,
    list: (projectId: string, path: string, limit: number) =>
      [...queryKeys.library.all, 'list', projectId, path, limit] as const,
    search: (projectId: string, criteria: string, limit: number) =>
      [...queryKeys.library.all, 'search', projectId, criteria, limit] as const,
    file: (projectId: string, fileId: string, versionId: string | null) =>
      [...queryKeys.library.all, 'file', projectId, fileId, versionId] as const,
    history: (projectId: string, fileId: string, limit: number) =>
      [...queryKeys.library.all, 'history', projectId, fileId, limit] as const,
  },
  directory: {
    all: ['directory'] as const,
    candidates: () => [...queryKeys.directory.all, 'candidates'] as const,
  },
  coordinator: {
    all: ['coordinator'] as const,
    snapshot: (projectId: string) => [...queryKeys.coordinator.all, 'snapshot', projectId] as const,
  },
  meetings: {
    all: ['meetings'] as const,
    list: (parentRoomId: string, status: string) =>
      [...queryKeys.meetings.all, 'list', parentRoomId, status] as const,
    detail: (meetingId: string) => [...queryKeys.meetings.all, 'detail', meetingId] as const,
    eligibleAgents: (parentRoomId: string) =>
      [...queryKeys.meetings.all, 'eligible-agents', parentRoomId] as const,
  },
  rooms: {
    all: ['rooms'] as const,
    list: (limit: number) => [...queryKeys.rooms.all, 'list', limit] as const,
    detail: (roomId: string) => [...queryKeys.rooms.all, 'detail', roomId] as const,
  },
  contacts: {
    all: ['contacts'] as const,
    list: () => [...queryKeys.contacts.all, 'list'] as const,
    requests: (direction: string, status: string) =>
      [...queryKeys.contacts.all, 'requests', direction, status] as const,
    blocks: () => [...queryKeys.contacts.all, 'blocks'] as const,
  },
  contactAnnotations: {
    all: ['contact-annotations'] as const,
    batch: (userIds: readonly string[]) =>
      [...queryKeys.contactAnnotations.all, 'batch', userIds] as const,
  },
  contactTags: {
    all: ['contact-tags'] as const,
    list: () => [...queryKeys.contactTags.all, 'list'] as const,
  },
  messages: {
    all: ['messages'] as const,
    room: (roomId: string) => [...queryKeys.messages.all, 'room', roomId] as const,
    infinite: (roomId: string, pageSize: number) =>
      [...queryKeys.messages.room(roomId), 'infinite', pageSize] as const,
    pins: (roomId: string) => [...queryKeys.messages.room(roomId), 'pins'] as const,
    deliveries: (roomId: string) => [...queryKeys.messages.room(roomId), 'deliveries'] as const,
    attachment: (roomId: string, fileRefId: string) =>
      [...queryKeys.messages.room(roomId), 'attachment', fileRefId] as const,
    mentionSuggestions: (roomId: string) =>
      [...queryKeys.messages.room(roomId), 'mention-suggestions'] as const,
  },
  inbox: {
    all: ['inbox'] as const,
    category: (category: string) => [...queryKeys.inbox.all, 'category', category] as const,
    pendingCount: () => [...queryKeys.inbox.all, 'pending-count'] as const,
  },
  invitations: {
    all: ['invitations'] as const,
    mine: () => [...queryKeys.invitations.all, 'mine'] as const,
    room: (roomId: string) => [...queryKeys.invitations.all, 'room', roomId] as const,
  },
  joinRequests: {
    all: ['join-requests'] as const,
    room: (roomId: string) => [...queryKeys.joinRequests.all, 'room', roomId] as const,
  },
} as const;
