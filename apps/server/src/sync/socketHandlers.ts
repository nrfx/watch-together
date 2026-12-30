import type { IncomingMessage } from 'node:http';
import { rateLimit } from '../security/rateLimit.js';
import type { RoomChat } from '../chat/chatHandlers.js';
import type { Server, Socket } from 'socket.io';
import {
  participantWatchingSchema,
  roomJoinSchema,
  syncAdSchema,
  syncBufferingSchema,
  syncCommandSchema,
  syncHoldSchema,
  syncPingSchema,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '@watch-together/shared';
import { verifyPassword } from '../security/password.js';
import type { RoomManager } from '../rooms/roomManager.js';

type SocketData = {
  roomId?: string;
  clientId?: string;
};

export function registerSocketHandlers(
  io: Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>,
  manager: RoomManager,
  chat: RoomChat,
  allowPassword: (request: IncomingMessage) => boolean,
): void {
  io.on(
    'connection',
    (
      socket: Socket<
        ClientToServerEvents,
        ServerToClientEvents,
        Record<string, never>,
        SocketData
      >,
    ) => {
      const allowEvent = rateLimit(150, 5000);
      const allowCommand = rateLimit(30, 5000);
      const allowJoin = rateLimit(8, 10000);
      const limited = { ok: false as const, code: 'RATE_LIMIT' as const, message: 'Слишком часто. Повторите позже.' };
      socket.use(([event, ...args], next) => {
        if (!allowEvent()) {
          socket.disconnect(true);
          return;
        }
        if (event === 'sync:requestState' || event === 'sync:continueWithoutWaiting') {
          if (args.length) return;
        }
        next();
      });
      const authorizeUpload = chat.bind(socket);
      socket.on('sync:ping', (payload, ack) => {
        const parsed = syncPingSchema.safeParse(payload);
        if (!parsed.success || typeof ack !== 'function') return;
        ack({
          clientSentMs: parsed.data.clientSentMs,
          serverMs: Date.now(),
        });
      });

      socket.on('room:join', async (payload, ack) => {
        if (typeof ack !== 'function') return;
        if (!allowJoin()) return ack(limited);
        const parsed = roomJoinSchema.safeParse(payload);
        if (!parsed.success) {
          ack({
            ok: false,
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Некорректные данные входа.',
          });
          return;
        }

        const { roomId, clientId, name, avatar, password } = parsed.data;
        const record = manager.getPasswordHash(roomId);
        if (!record.exists) {
          ack({
            ok: false,
            code: 'NOT_FOUND',
            message: 'Комната не найдена.',
          });
          return;
        }

        if (record.passwordHash) {
          if (!allowPassword(socket.request)) return ack(limited);
          const valid = password
            ? await verifyPassword(password, record.passwordHash)
            : false;
          if (!valid) {
            ack({
              ok: false,
              code: 'WRONG_PASSWORD',
              message: 'Неверный пароль комнаты.',
            });
            return;
          }
        }

        if (!socket.connected) return;
        // If this socket was previously in another room, clean it up cleanly.
        if (socket.data.roomId && socket.data.clientId && (socket.data.roomId !== roomId || socket.data.clientId !== clientId)) {
          const prevRoomId = socket.data.roomId;
          const prev = manager.leaveSocket(prevRoomId, socket.data.clientId, socket.id);
          authorizeUpload();
          await socket.leave(prevRoomId);
          socket.data = {};
          io.to(prevRoomId).emit('room:participants', {
            participants: prev.participants,
          });
          if (prev.stateChanged && prev.state) {
            io.to(prevRoomId).emit('room:state', {
              state: prev.state,
              serverNowMs: Date.now(),
              reason: 'waiting_changed',
            });
          }
        }

        const joinRes = manager.joinRoom({
          roomId,
          socketId: socket.id,
          clientId,
          name,
          avatar,
        });
        if (!joinRes.ok) {
          ack(joinRes);
          return;
        }

        socket.data.roomId = roomId;
        socket.data.clientId = clientId;
        await socket.join(roomId);

        const serverNowMs = Date.now();
        ack({
          ok: true,
          uploadToken: authorizeUpload(roomId),
          snapshot: {
            roomId,
            selfId: clientId,
            maxParticipants: joinRes.maxParticipants,
            state: joinRes.state,
            participants: joinRes.participants,
            serverNowMs,
          },
        });

        io.to(roomId).emit('room:participants', {
          participants: joinRes.participants,
        });
      });

      socket.on('sync:command', (payload, ack) => {
        if (ack !== undefined && typeof ack !== 'function') return;
        if (!allowCommand()) return ack?.(limited);
        const roomId = socket.data.roomId;
        const clientId = socket.data.clientId;
        if (!roomId || !clientId) {
          ack?.({
            ok: false,
            code: 'NOT_IN_ROOM',
            message: 'Сначала войдите в комнату.',
          });
          return;
        }

        const parsed = syncCommandSchema.safeParse(payload);
        if (!parsed.success) {
          ack?.({
            ok: false,
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Некорректная команда.',
          });
          return;
        }

        const nowMs = Date.now();
        const result = manager.executeCommand(roomId, parsed.data, nowMs);
        if (!result.ok) {
          const freshState = manager.getState(roomId) ?? undefined;
          if (freshState) {
            socket.emit('room:state', {
              state: freshState,
              serverNowMs: nowMs,
              reason: 'resync',
            });
          }
          ack?.({
            ok: false,
            code: result.code,
            message: result.message,
            state: freshState,
            serverNowMs: nowMs,
          });
          return;
        }

        // Broadcast authoritative state to everyone in the room, including the sender.
        io.to(roomId).emit('room:state', {
          state: result.state,
          serverNowMs: nowMs,
          actorId: clientId,
          reason: result.reason,
        });
        chat.system(roomId, clientId, parsed.data);
        if (parsed.data.type === 'load') {
          io.to(roomId).emit('room:participants', {
            participants: manager.getParticipants(roomId),
          });
        }
        ack?.({
          ok: true,
          state: result.state,
          serverNowMs: nowMs,
        });
      });

      socket.on('sync:buffering', (payload) => {
        const roomId = socket.data.roomId;
        const clientId = socket.data.clientId;
        if (!roomId || !clientId) return;
        const parsed = syncBufferingSchema.safeParse(payload);
        if (!parsed.success) return;

        const nowMs = Date.now();
        const res = manager.setWaitingReason(
          roomId,
          clientId,
          'buffering',
          parsed.data.buffering,
          nowMs,
        );
        io.to(roomId).emit('room:participants', { participants: res.participants });
        if (res.stateChanged && res.state) {
          io.to(roomId).emit('room:state', {
            state: res.state,
            serverNowMs: nowMs,
            actorId: clientId,
            reason: parsed.data.buffering ? 'buffering_start' : 'buffering_end',
          });
        }
      });

      socket.on('sync:ad', (payload) => {
        const roomId = socket.data.roomId;
        const clientId = socket.data.clientId;
        if (!roomId || !clientId) return;
        const parsed = syncAdSchema.safeParse(payload);
        if (!parsed.success) return;

        const nowMs = Date.now();
        const res = manager.setWaitingReason(
          roomId,
          clientId,
          'ad',
          parsed.data.inAd,
          nowMs,
        );
        io.to(roomId).emit('room:participants', { participants: res.participants });
        if (res.stateChanged && res.state) {
          io.to(roomId).emit('room:state', {
            state: res.state,
            serverNowMs: nowMs,
            actorId: clientId,
            reason: parsed.data.inAd ? 'ad_start' : 'ad_end',
          });
        }
      });

      socket.on('sync:hold', (payload) => {
        const roomId = socket.data.roomId;
        const clientId = socket.data.clientId;
        if (!roomId || !clientId) return;
        const parsed = syncHoldSchema.safeParse(payload);
        if (!parsed.success) return;

        const nowMs = Date.now();
        const res = manager.setWaitingReason(
          roomId,
          clientId,
          'manual',
          parsed.data.holding,
          nowMs,
        );
        io.to(roomId).emit('room:participants', { participants: res.participants });
        if (res.stateChanged && res.state) {
          io.to(roomId).emit('room:state', {
            state: res.state,
            serverNowMs: nowMs,
            actorId: clientId,
            reason: parsed.data.holding ? 'manual_hold' : 'manual_release',
          });
        }
      });

      socket.on('sync:continueWithoutWaiting', () => {
        const roomId = socket.data.roomId;
        const clientId = socket.data.clientId;
        if (!roomId || !clientId) return;

        const nowMs = Date.now();
        const res = manager.clearAllWaiting(roomId, nowMs);
        io.to(roomId).emit('room:participants', { participants: res.participants });
        if (res.stateChanged && res.state) {
          io.to(roomId).emit('room:state', {
            state: res.state,
            serverNowMs: nowMs,
            actorId: clientId,
            reason: 'continue_without_waiting',
          });
        }
      });

      socket.on('sync:requestState', () => {
        const roomId = socket.data.roomId;
        if (!roomId) return;
        const state = manager.getState(roomId);
        if (!state) return;
        socket.emit('room:state', {
          state,
          serverNowMs: Date.now(),
          reason: 'request_state',
        });
        socket.emit('room:participants', {
          participants: manager.getParticipants(roomId),
        });
      });

      socket.on('participant:watching', (payload) => {
        const roomId = socket.data.roomId;
        const clientId = socket.data.clientId;
        if (!roomId || !clientId) return;
        const parsed = participantWatchingSchema.safeParse(payload);
        if (!parsed.success) return;

        const participants = manager.setWatching(
          roomId,
          clientId,
          parsed.data.watching,
        );
        io.to(roomId).emit('room:participants', { participants });
      });

      socket.on('disconnect', () => {
        const roomId = socket.data.roomId;
        const clientId = socket.data.clientId;
        if (!roomId || !clientId) return;

        const nowMs = Date.now();
        const res = manager.leaveSocket(roomId, clientId, socket.id, nowMs);
        io.to(roomId).emit('room:participants', { participants: res.participants });
        if (res.stateChanged && res.state) {
          io.to(roomId).emit('room:state', {
            state: res.state,
            serverNowMs: nowMs,
            actorId: clientId,
            reason: 'participant_disconnected',
          });
        }
      });
    },
  );
}
