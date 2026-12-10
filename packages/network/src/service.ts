import type { Db } from '@webots/db';
import { AnnotationService } from './annotation-service.ts';
import { ContactService } from './contact-service.ts';
import { DeliveryService } from './delivery-service.ts';
import { DeviceService } from './device-service.ts';
import { MessageService } from './message-service.ts';
import { MessageSearchService } from './message-search-service.ts';
import { MentionSuggestionService } from './mention-suggestion-service.ts';
import { RoomGovernanceService } from './room-governance-service.ts';
import { RoomInvitationService } from './room-invitation-service.ts';
import { RoomJoinRequestService } from './room-join-request-service.ts';
import { RoomService } from './room-service.ts';
import { SearchService } from './search-service.ts';
import { StreamService } from './stream-service.ts';
import type { MessageAttachmentPort } from './attachments.ts';
import type { SendMessageResult } from './contracts.ts';
import type { RoomWorkspacePort } from './workspace.ts';

export interface NetworkServiceOptions {
  /** Files-domain post-commit hook for room workspace grants. */
  readonly workspace?: RoomWorkspacePort | null;
  /** Files-domain ACD resolver for message attachments. */
  readonly attachments?: MessageAttachmentPort | null;
  /** Server-side post-commit message observer; never blocks or fails the send. */
  readonly onMessageCommitted?: ((result: SendMessageResult) => void) | null;
}

export class NetworkService {
  readonly rooms: RoomService;
  readonly invitations: RoomInvitationService;
  readonly joinRequests: RoomJoinRequestService;
  readonly governance: RoomGovernanceService;
  readonly contacts: ContactService;
  readonly annotations: AnnotationService;
  readonly messages: MessageService;
  readonly messageSearch: MessageSearchService;
  readonly mentionSuggestions: MentionSuggestionService;
  readonly deliveries: DeliveryService;
  readonly devices: DeviceService;
  readonly streams: StreamService;
  readonly search: SearchService;

  constructor(db: Db, options: NetworkServiceOptions = {}) {
    this.rooms = new RoomService(db, { workspace: options.workspace ?? null });
    this.invitations = new RoomInvitationService(db, this.rooms);
    this.joinRequests = new RoomJoinRequestService(db, this.rooms);
    this.governance = new RoomGovernanceService(db, this.rooms);
    this.contacts = new ContactService(db);
    this.annotations = new AnnotationService(db);
    this.messages = new MessageService(db, {
      attachments: options.attachments ?? null,
      meetingMembers: this.rooms,
      onMessageCommitted: options.onMessageCommitted ?? null,
    });
    this.messageSearch = new MessageSearchService(db);
    this.mentionSuggestions = new MentionSuggestionService(db);
    this.deliveries = new DeliveryService(db, { finalReplies: this.messages });
    this.devices = new DeviceService(db);
    this.streams = new StreamService(db);
    this.search = new SearchService(db);
  }
}

export function createNetworkService(
  db: Db,
  options: NetworkServiceOptions = {},
): NetworkService {
  return new NetworkService(db, options);
}
