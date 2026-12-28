import { io, type Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@watch-together/shared';

export type RoomSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export function createRoomSocket(): RoomSocket {
  return io({
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 4_000,
  });
}
