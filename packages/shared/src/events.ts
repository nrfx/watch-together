import type { ClientChatEvents, ServerChatEvents } from './chat.js';
import type {
  Participant,
  RoomSnapshot,
  RoomState,
  SyncCommand,
} from './types.js';

export type SyncPingPayload = {
  clientSentMs: number;
};

export type SyncPongResponse = {
  clientSentMs: number;
  serverMs: number;
};

export type RoomJoinPayload = {
  roomId: string;
  clientId: string;
  name: string;
  avatar: string;
  password?: string;
};

export type RoomJoinAck =
  | { ok: true; snapshot: RoomSnapshot; uploadToken: string }
  | {
      ok: false;
      code:
        | 'VALIDATION_ERROR'
        | 'NOT_FOUND'
        | 'WRONG_PASSWORD'
        | 'RATE_LIMIT'
        | 'ROOM_FULL';
      message: string;
    };

export type SyncCommandAck =
  | { ok: true; state: RoomState; serverNowMs: number }
  | {
      ok: false;
      code: 'VALIDATION_ERROR' | 'NOT_IN_ROOM' | 'STALE_SEQ' | 'NO_SOURCE' | 'RATE_LIMIT';
      message: string;
      state?: RoomState;
      serverNowMs?: number;
    };

export type RoomStateEventPayload = {
  state: RoomState;
  serverNowMs: number;
  actorId?: string;
  reason?: string;
};

export type ClientToServerEvents = ClientChatEvents & {
  'sync:ping': (
    payload: SyncPingPayload,
    ack: (res: SyncPongResponse) => void,
  ) => void;
  'room:join': (
    payload: RoomJoinPayload,
    ack: (res: RoomJoinAck) => void,
  ) => void;
  'sync:command': (
    payload: SyncCommand,
    ack?: (res: SyncCommandAck) => void,
  ) => void;
  'sync:buffering': (payload: { buffering: boolean }) => void;
  'sync:ad': (payload: { inAd: boolean }) => void;
  'sync:hold': (payload: { holding: boolean }) => void;
  'sync:continueWithoutWaiting': () => void;
  'sync:requestState': () => void;
  'participant:watching': (payload: { watching: boolean }) => void;
};

export type ServerToClientEvents = ServerChatEvents & {
  'room:state': (payload: RoomStateEventPayload) => void;
  'room:participants': (payload: { participants: Participant[] }) => void;
  'room:error': (payload: { code: string; message: string }) => void;
};
