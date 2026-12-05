import type { Db } from '@webots/db';
import { ContactService } from './contact-service.ts';
import { DeliveryService } from './delivery-service.ts';
import { DeviceService } from './device-service.ts';
import { MessageService } from './message-service.ts';
import { RoomGovernanceService } from './room-governance-service.ts';
import { RoomInvitationService } from './room-invitation-service.ts';
import { RoomJoinRequestService } from './room-join-request-service.ts';
import { RoomService } from './room-service.ts';
import { SearchService } from './search-service.ts';
import { StreamService } from './stream-service.ts';

export class NetworkService {
  readonly rooms: RoomService;
  readonly invitations: RoomInvitationService;
  readonly joinRequests: RoomJoinRequestService;
  readonly governance: RoomGovernanceService;
  readonly contacts: ContactService;
  readonly messages: MessageService;
  readonly deliveries: DeliveryService;
  readonly devices: DeviceService;
  readonly streams: StreamService;
  readonly search: SearchService;

  constructor(db: Db) {
    this.rooms = new RoomService(db);
    this.invitations = new RoomInvitationService(db, this.rooms);
    this.joinRequests = new RoomJoinRequestService(db, this.rooms);
    this.governance = new RoomGovernanceService(db, this.rooms);
    this.contacts = new ContactService(db);
    this.messages = new MessageService(db);
    this.deliveries = new DeliveryService(db);
    this.devices = new DeviceService(db);
    this.streams = new StreamService(db);
    this.search = new SearchService(db);
  }
}

export function createNetworkService(db: Db): NetworkService {
  return new NetworkService(db);
}
