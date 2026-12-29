import { randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import {
  chatSendSchema, historySchema, receiptSchema, reactionSchema,
  type ClientToServerEvents, type ServerToClientEvents, type SyncCommand,
} from '@watch-together/shared';
import type { RoomManager } from '../rooms/roomManager.js';
import type { ChatRepository } from './chatRepository.js';

type SocketData = { roomId?: string; clientId?: string };
type RoomServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
type RoomSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

export function rateLimit(count: number, interval: number) {
  const times: number[] = [];
  return (now = Date.now()) => {
    while (times.length && times[0] <= now - interval) times.shift();
    if (times.length >= count) return false;
    times.push(now);
    return true;
  };
}

export class RoomChat {
  private uploads = new Map<string, string>();

  constructor(private readonly io: RoomServer, private readonly manager: RoomManager,
              readonly repo: ChatRepository) {}

  uploadRoom(token: string) {
    return this.uploads.get(token);
  }

  announceSticker(room: string, id: string) {
    this.io.to(room).emit('chat:sticker', id);
  }

  system(room: string, client: string, command: SyncCommand) {
    const sender = this.manager.getParticipants(room).find(p => p.id === client);
    if (!sender || command.type === 'rate') return;
    const descriptions = {
      load: 'смена видео',
      play: 'воспроизведение',
      pause: 'пауза',
      seek: 'перемотка',
    };
    let body = descriptions[command.type];
    if (command.type === 'seek') {
      const seconds = Math.floor(command.positionSec);
      body += ' на ' + Math.floor(seconds / 60) + '∶' + String(seconds % 60).padStart(2, '0');
    }
    const result = this.repo.save(room, sender, { kind: 'system', body });
    if (result) this.io.to(room).emit('chat:message', result.message);
  }

  bind(socket: RoomSocket) {
    const send = rateLimit(12, 5000);
    const history = rateLimit(12, 5000);
    const typing = rateLimit(8, 3000);
    const react = rateLimit(6, 3000);
    const receipt = rateLimit(50, 5000);
    let token = randomUUID();
    const failure = { ok: false as const, message: 'Слишком часто. Попробуйте ещё раз через несколько секунд.' };
    const invalid = { ok: false as const, message: 'Проверьте сообщение и подключение к комнате.' };
    const member = () => {
      const room = socket.data.roomId;
      if (!room || !socket.rooms.has(room)) return;
      const sender = this.manager.getParticipants(room).find(p => p.id === socket.data.clientId);
      if (sender) return { room, sender };
    };

    socket.on('chat:send', (payload, ack) => {
      if (typeof ack !== 'function') return;
      if (!send()) return ack(failure);
      const current = member();
      const parsed = chatSendSchema.safeParse(payload);
      if (!current || !parsed.success) return ack(invalid);
      const result = this.repo.save(current.room, current.sender, parsed.data);
      if (!result) return ack(invalid);
      ack({ ok: true, message: result.message });
      if (result.inserted) this.io.to(current.room).emit('chat:message', result.message);
    });
    socket.on('chat:history', (query, ack) => {
      if (typeof ack !== 'function') return;
      if (!history()) return ack(failure);
      const current = member();
      const parsed = historySchema.safeParse(query);
      if (!current || !parsed.success) return ack(invalid);
      ack({ ok: true, ...this.repo.history(current.room, parsed.data.before) });
    });
    socket.on('chat:received', payload => {
      if (!receipt()) return;
      const current = member();
      const parsed = receiptSchema.safeParse(payload);
      if (!current || !parsed.success) return;
      const ids = this.repo.receive(current.room, current.sender.id, parsed.data);
      if (ids.length) this.io.to(current.room).emit('chat:delivered', ids);
    });
    socket.on('chat:typing', active => {
      if (typeof active !== 'boolean' || !typing()) return;
      const current = member();
      if (!current) return;
      const { id, name } = current.sender;
      socket.to(current.room).volatile.emit('chat:typing', { senderId: id, name, active });
    });
    socket.on('reaction:send', payload => {
      if (!react()) return;
      const current = member();
      const parsed = reactionSchema.safeParse(payload);
      if (current && parsed.success) this.io.to(current.room).volatile.emit('reaction:burst', parsed.data);
    });
    socket.on('disconnect', () => this.uploads.delete(token));
    return (room?: string) => {
      this.uploads.delete(token);
      token = randomUUID();
      if (room && socket.connected) this.uploads.set(token, room);
      return token;
    };
  }
}
