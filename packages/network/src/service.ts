import type { Db } from '@webots/db';
import { DeliveryService } from './delivery-service.ts';
import { MessageService } from './message-service.ts';
import { RoomService } from './room-service.ts';

export class NetworkService {
  readonly rooms: RoomService;
  readonly messages: MessageService;
  readonly deliveries: DeliveryService;

  constructor(db: Db) {
    this.rooms = new RoomService(db);
    this.messages = new MessageService(db);
    this.deliveries = new DeliveryService(db);
  }
}

export function createNetworkService(db: Db): NetworkService {
  return new NetworkService(db);
}
