import type { NetworkPrincipal } from '@webots/network';

export type MeetingPrincipal = NetworkPrincipal;
export type MeetingStatus = 'active' | 'archived';
export type MeetingSummaryStatus = 'pending' | 'generating' | 'ready' | 'failed';
export type MeetingSummaryStorage = 'inline' | 'library';
export type MeetingEndReason = 'manual' | 'idle_timeout' | 'max_duration' | 'parent_dissolved';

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
  readonly role: 'owner' | 'admin' | 'member';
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
  readonly endReason: MeetingEndReason | null;
  readonly participantCount: number;
  readonly agentCount: number;
  readonly unreadCount: number;
  readonly lastMessageAt: string | null;
  readonly summary: {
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
  };
  readonly capabilities: MeetingCapabilities;
}

export interface MeetingDetailView extends MeetingView {
  readonly participants: readonly MeetingParticipant[];
  readonly summaryMarkdown: string | null;
  readonly notificationMessageId: string | null;
}

export interface MeetingCursor { readonly startedAt: string; readonly id: string }
export interface MeetingPage {
  readonly meetings: readonly MeetingView[];
  readonly nextCursor: MeetingCursor | null;
  readonly hasMore: boolean;
}
export interface CreateMeetingInput {
  readonly parentRoomId: string;
  readonly title?: string | null;
  readonly participantUserIds: readonly string[];
  readonly requestId: string;
}
export interface ListMeetingsInput {
  readonly parentRoomId: string;
  readonly status?: MeetingStatus | 'all';
  readonly limit?: number;
  readonly cursor?: MeetingCursor | null;
}
export interface MeetingMutationResult { readonly meeting: MeetingDetailView; readonly replayed: boolean }

export interface TranscriptMessage {
  readonly id: string;
  readonly roomSeq: string;
  readonly senderUserId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly body: string;
  readonly createdAt: string;
}
export interface MeetingTranscript {
  readonly messages: readonly TranscriptMessage[];
  readonly messageCount: number;
  readonly omittedCount: number;
  readonly speakers: readonly { readonly userId: string; readonly displayName: string; readonly count: number }[];
  readonly lastSpeaker: { readonly displayName: string; readonly createdAt: string } | null;
}
export interface MeetingMinutesContext {
  readonly meetingId: string;
  readonly organizationId: string;
  readonly createdByUserId: string;
  readonly parentRoomId: string;
  readonly projectId: string | null;
  readonly title: string;
  readonly parentRoomTitle: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly endReason: MeetingEndReason | null;
  readonly participants: readonly MeetingParticipant[];
  readonly transcript: MeetingTranscript;
}
