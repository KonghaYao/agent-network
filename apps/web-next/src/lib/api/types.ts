export interface UserSummary {
  readonly id: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

export interface OrganizationSummary {
  readonly id: string;
  readonly name: string;
  readonly roles: readonly string[];
}

export interface MeResponse {
  readonly user: UserSummary;
  readonly organization: OrganizationSummary | null;
  readonly organizations: readonly OrganizationSummary[];
  readonly scopes: readonly string[];
}

export type ProjectRole = 'owner' | 'admin' | 'member' | 'viewer';
export type ProjectStatus = 'active' | 'archived';

export interface ProjectView {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: ProjectStatus;
  readonly createdBy: string;
  readonly membershipGeneration: string;
  readonly role: ProjectRole;
  readonly memberCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Kept as an alias so existing shell code keeps its meaning. */
export type ProjectSummary = ProjectView;

export interface ProjectMemberView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly role: ProjectRole;
  readonly joinedAt: string;
}

export interface ProjectRoomView {
  readonly roomId: string;
  readonly roomKind: 'group';
  readonly title: string | null;
  readonly linkedAt: string;
}

export interface ProjectDetailView {
  readonly project: ProjectView;
  readonly members: readonly ProjectMemberView[];
  readonly rooms: readonly ProjectRoomView[];
}

export type ProjectInvitationStatus = 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';

export interface ProjectInvitationView {
  readonly id: string;
  readonly projectId: string;
  readonly inviterUserId: string;
  readonly inviterDisplayName: string;
  readonly inviteeUserId: string;
  readonly inviteeDisplayName: string;
  readonly role: ProjectRole;
  readonly status: ProjectInvitationStatus;
  readonly createdAt: string;
  readonly expiresAt: string | null;
}

export interface ProjectsResponse {
  readonly organizationId: string | null;
  readonly projects: readonly ProjectView[];
}

export interface CreateProjectResult {
  readonly project: ProjectDetailView;
  readonly replayed: boolean;
}

export interface ActivityView {
  readonly id: string;
  readonly projectId: string;
  readonly taskId: string | null;
  readonly actorUserId: string | null;
  readonly actorDisplayName: string | null;
  readonly action: string;
  readonly ref: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export type TaskStatus = 'pending' | 'running' | 'blocked' | 'done' | 'closed';

export interface TaskProgress {
  readonly total: number;
  readonly done: number;
  readonly percent: number;
}

export interface TaskView {
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly status: TaskStatus;
  readonly createdBy: string;
  readonly assigneeUserId: string | null;
  readonly assigneeDisplayName: string | null;
  readonly sourceRoomId: string | null;
  readonly sourceRoomTitle: string | null;
  readonly sourceMessageId: string | null;
  readonly sourceHidden: boolean;
  readonly personalHidden: boolean;
  readonly resultSummary: string | null;
  readonly resultFileRefId: string | null;
  readonly blockedReason: string | null;
  readonly closedReason: string | null;
  readonly sortKey: string;
  readonly revision: string;
  readonly assignmentRevision: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
  readonly progress: TaskProgress | null;
  /** Board list rows render these inline; loaded in one batch by the server. */
  readonly todos: readonly TodoView[];
  readonly todoCount: number;
  readonly doneTodoCount: number;
}

export type TodoStatus = TaskStatus;

export interface TodoView {
  readonly id: string;
  readonly taskId: string;
  readonly title: string;
  readonly status: TodoStatus;
  readonly assigneeUserId: string | null;
  readonly assigneeDisplayName: string | null;
  readonly createdBy: string;
  readonly sortKey: string;
  readonly revision: string;
  readonly blockedReason: string | null;
  readonly closedReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
}

export interface DependencyView {
  readonly taskId: string;
  readonly dependsOnTaskId: string;
  readonly dependsOnTitle: string;
  readonly dependsOnStatus: TaskStatus;
  readonly createdAt: string;
}

export interface TaskDetailView extends TaskView {
  readonly dependsOn: readonly DependencyView[];
  readonly projectRole: ProjectRole;
}

export type MyTasksFilter = 'assigned' | 'created';

export type DeliveryStatus = 'pending' | 'claimed' | 'completed' | 'failed' | 'cancelled';

/** The subset of a delivery the task receipt card needs; the server only returns own deliveries. */
export interface TaskReceiptView {
  readonly id: string;
  readonly recipientUserId: string;
  readonly originKind: 'message' | 'task_assignment';
  readonly originId: string;
  readonly status: DeliveryStatus;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly claimedAt: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly lastError: string | null;
  readonly updatedAt: string;
}

export type FileScope = 'project' | 'room' | 'organization';
export type FileSpacePurpose = 'library' | 'workspace' | 'room';
export type FileSpaceStatus = 'provisioning' | 'ready' | 'error';

export interface FileSpaceView {
  readonly id: string;
  readonly projectId: string | null;
  readonly roomId: string | null;
  readonly organizationId: string;
  readonly purpose: FileSpacePurpose;
  readonly status: FileSpaceStatus;
  readonly template: readonly string[];
  readonly readyAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type FileEntryKind = 'file' | 'folder';

export interface FileEntryView {
  readonly id: string;
  readonly kind: FileEntryKind;
  readonly name: string;
  readonly path: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly fileId: string | null;
  readonly versionId: string | null;
  readonly versionSeq: number | null;
  readonly hash: string | null;
  readonly sizeBytes: number | null;
  readonly mediaType: string | null;
  readonly authorUserId: string | null;
  readonly authorActorId: string | null;
  readonly authorName: string | null;
  readonly expiresAt: string | null;
}

export interface FileListResult {
  readonly space: FileSpaceView;
  readonly path: string;
  readonly entries: readonly FileEntryView[];
  readonly nextCursor: string | null;
  readonly eof: boolean;
}

export interface FileSearchHitView {
  readonly fileId: string;
  readonly versionId: string;
  readonly name: string;
  readonly path: string;
  readonly versionSeq: number;
  readonly hash: string;
  readonly sizeBytes: number;
  readonly mediaType: string;
  readonly authorUserId: string | null;
  readonly authorActorId: string;
  readonly authorName: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly indexed: boolean;
}

export interface FileSearchResult {
  readonly space: FileSpaceView;
  readonly hits: readonly FileSearchHitView[];
  readonly nextCursor: string | null;
  readonly eof: boolean;
}

export interface FileDownloadTicket {
  readonly url: string;
  readonly shareId: string;
  readonly expiresAt: string;
}

export interface FileReadResult {
  readonly space: FileSpaceView;
  readonly fileRefId: string | null;
  readonly fileId: string;
  readonly versionId: string;
  readonly versionSeq: number;
  readonly revision: number;
  readonly path: string;
  readonly name: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly hash: string;
  readonly authorUserId: string | null;
  readonly authorActorId: string;
  readonly authorName: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly encoding: 'utf8' | 'ticket';
  readonly contentText: string | null;
  readonly download: FileDownloadTicket | null;
}

export interface FileWriteResult {
  readonly space: FileSpaceView;
  readonly entry: FileEntryView;
  readonly fileRefId: string;
  readonly created: boolean;
}

export interface FileVersionView {
  readonly versionId: string;
  readonly versionSeq: number;
  readonly hash: string;
  readonly sizeBytes: number;
  readonly mediaType: string;
  readonly authorUserId: string | null;
  readonly authorActorId: string;
  readonly authorName: string | null;
  readonly createdAt: string;
}

export interface FileHistoryResult {
  readonly space: FileSpaceView;
  readonly fileId: string;
  readonly versions: readonly FileVersionView[];
  readonly nextCursor: string | null;
  readonly eof: boolean;
}

export interface FileMoveResult {
  readonly space: FileSpaceView;
  readonly entry: FileEntryView;
}

export interface FileShareResult {
  readonly space: FileSpaceView;
  readonly fileId: string;
  readonly versionId: string;
  readonly versionSeq: number;
  readonly name: string;
  readonly path: string;
  readonly shareId: string;
  readonly url: string;
  readonly expiresAt: string;
}

export interface OrganizationPersonView {
  readonly userId: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

export interface AgentView {
  readonly id: string;
  readonly kind: 'agent';
  readonly displayName: string;
  readonly avatarUrl: string | null;
  readonly description: string | null;
  readonly status: string;
  readonly archivedAt: string | null;
}

export interface DirectoryCandidate {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly source: 'people' | 'agents' | 'contacts' | 'manual';
}

export interface NetworkContact {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
}

export interface ContactsResponse {
  readonly contacts: readonly NetworkContact[];
}

export type ContactRequestStatus = 'pending' | 'accepted' | 'declined' | 'cancelled';

export interface ContactRequestView {
  readonly id: string;
  readonly requesterUserId: string;
  readonly requesterDisplayName: string;
  readonly recipientUserId: string;
  readonly recipientDisplayName: string;
  readonly message: string | null;
  readonly status: ContactRequestStatus;
  readonly createdAt: string;
  readonly respondedAt: string | null;
}

export interface BlockView {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
  readonly reason: string | null;
  readonly createdAt: string;
}

/**
 * Private per-owner note and labels for one contact, room member or Agent.
 * The server never exposes another user's annotations.
 */
export interface ContactTagView {
  readonly id: string;
  readonly name: string;
}

export interface ContactAnnotationView {
  readonly userId: string;
  readonly remark: string | null;
  readonly tags: readonly ContactTagView[];
}

export interface UpdateContactAnnotationInput {
  /** Omitted leaves the remark unchanged; `null` removes it. */
  readonly remark?: string | null;
  /** Omitted leaves links unchanged; an array replaces the target's tags. */
  readonly tagIds?: readonly string[];
}

export type RoomKind = 'direct' | 'group' | 'meeting';

export interface RoomMeetingRef {
  readonly meetingId: string;
  readonly parentRoomId: string;
  readonly title: string;
  readonly status: 'active' | 'archived';
  readonly endedAt: string | null;
  readonly summaryStatus: 'pending' | 'generating' | 'ready' | 'failed';
}

export interface MeetingsResponse {
  readonly meetings: readonly import('@/features/meetings/api/types').MeetingView[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}
export type PersonKind = 'human' | 'agent';

export interface NetworkPeer {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
}

export interface NetworkRoomSummary {
  readonly id: string;
  readonly organizationId: string;
  readonly kind: RoomKind;
  readonly meeting?: RoomMeetingRef | null;
  readonly title: string | null;
  readonly status: 'active' | 'dissolved';
  readonly headSeq: string;
  readonly lastMessageSeq: string;
  readonly lastMessageAt: string | null;
  readonly membershipGeneration: string;
  readonly unreadCount: number;
  readonly memberCount: number;
  readonly directPeer: NetworkPeer | null;
  readonly lastMessagePreview: string | null;
  readonly lastMessageSenderName: string | null;
  readonly createdAt: string;
}

export interface RoomsResponse {
  readonly rooms: readonly NetworkRoomSummary[];
}

export interface ApiErrorDetail {
  readonly field?: string;
  readonly reason: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: readonly ApiErrorDetail[];

  constructor(
    status: number,
    code: string,
    message: string,
    details: readonly ApiErrorDetail[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isUnauthorizedError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}
