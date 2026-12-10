export type MeetingStatus = 'active' | 'archived';
export type MeetingSummaryStatus = 'pending' | 'generating' | 'ready' | 'failed';
export type MeetingSummaryStorage = 'inline' | 'library';

export interface MeetingSummary {
  readonly status: MeetingSummaryStatus;
  readonly storage: MeetingSummaryStorage | null;
  readonly fileRefId: string | null;
  readonly fileId: string | null;
  readonly libraryPath: string | null;
  readonly versionId: string | null;
  readonly readyAt: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly attempts: number;
}

export interface MeetingCapabilities {
  readonly canReadTranscript: boolean;
  readonly canSend: boolean;
  readonly canEnd: boolean;
  readonly canManageParticipants: boolean;
  readonly canRetrySummary: boolean;
}

export interface MeetingParticipant {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly role: string;
  readonly joinedAt: string;
  readonly leftAt: string | null;
}

export interface MeetingView {
  readonly id: string;
  readonly organizationId: string;
  readonly parentRoomId: string;
  readonly parentRoomTitle: string | null;
  readonly roomId: string;
  readonly projectId: string | null;
  readonly title: string;
  readonly status: MeetingStatus;
  readonly createdByUserId: string;
  readonly createdByName: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly endedByUserId: string | null;
  readonly endedByName: string | null;
  readonly endReason: string | null;
  readonly participantCount: number;
  readonly agentCount: number;
  readonly unreadCount: number;
  readonly lastMessageAt: string | null;
  readonly summary: MeetingSummary;
  readonly capabilities: MeetingCapabilities;
}

export interface MeetingDetailView extends MeetingView {
  readonly participants: readonly MeetingParticipant[];
  readonly summaryMarkdown: string | null;
  readonly notificationMessageId: string | null;
}

export interface EligibleAgent {
  readonly userId: string;
  readonly displayName: string;
}

export interface EligibleAgentsResponse {
  readonly agents: readonly EligibleAgent[];
}

export interface MeetingResponse {
  readonly meeting: MeetingDetailView;
}

export interface CreateMeetingInput {
  readonly parentRoomId: string;
  readonly title?: string;
  readonly participantUserIds: readonly string[];
  readonly requestId: string;
}
