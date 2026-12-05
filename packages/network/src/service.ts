import type { Db } from '@webots/db';
import { DeliveryService } from './delivery-service.ts';
import { DeviceService } from './device-service.ts';
import { MessageService } from './message-service.ts';
import { RoomService } from './room-service.ts';
import { SearchService } from './search-service.ts';
import { StreamService } from './stream-service.ts';

export class NetworkService {
  readonly rooms: RoomService;
  readonly messages: MessageService;
  readonly deliveries: DeliveryService;
  readonly devices: DeviceService;
  readonly streams: StreamService;
  readonly search: SearchService;

  constructor(db: Db) {
    this.rooms = new RoomService(db);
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
