import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  historyPageSize, notoStickers, type ChatMessage, type ChatSend, type Participant,
} from '@watch-together/shared';

const columns = `id, sender_id AS senderId, sender_name AS senderName, sender_avatar AS senderAvatar,
  kind, body, created_at_ms AS createdAtMs, delivered`;
type Row = Omit<ChatMessage, 'delivered'> & { delivered: number };
function message(row: Row): ChatMessage {
  return { ...row, delivered: Boolean(row.delivered) };
}

export class ChatRepository {
  constructor(private readonly db: Database.Database) {}

  history(room: string, before = Number.MAX_SAFE_INTEGER) {
    const rows = this.db.prepare(`SELECT ${columns} FROM messages
      WHERE room_id = ? AND id < ? ORDER BY id DESC LIMIT ?`)
      .all(room, before, historyPageSize + 1) as Row[];
    const custom = this.db.prepare('SELECT id FROM custom_stickers WHERE room_id = ? ORDER BY created_at_ms DESC')
      .pluck().all(room) as string[];
    return { messages: rows.slice(0, historyPageSize).reverse().map(message), more: rows.length > historyPageSize, custom };
  }

  save(room: string, sender: Pick<Participant, 'id' | 'name' | 'avatar'>,
       data: ChatSend | { kind: 'system'; body: string }) {
    if (data.kind === 'sticker' && !Object.hasOwn(notoStickers, data.body) &&
        !this.db.prepare('SELECT 1 FROM custom_stickers WHERE id = ? AND room_id = ?').get(data.body, room)) {
      return null;
    }
    const key = data.kind === 'system' ? null : data.clientMsgId;
    const row = this.db.prepare(`INSERT INTO messages
      (room_id, client_msg_id, sender_id, sender_name, sender_avatar, kind, body, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING ${columns}`)
      .get(room, key, sender.id, sender.name, sender.avatar, data.kind, data.body, Date.now()) as Row | undefined;
    if (row) return { inserted: true, message: message(row) };
    const previous = this.db.prepare(`SELECT ${columns} FROM messages
      WHERE room_id = ? AND sender_id = ? AND client_msg_id = ?`).get(room, sender.id, key) as Row;
    return { inserted: false, message: message(previous) };
  }

  receive(room: string, recipient: string, ids: number[]) {
    return this.db.prepare(`UPDATE messages SET delivered = 1 WHERE room_id = ? AND sender_id <> ?
      AND delivered = 0 AND kind <> 'system' AND id IN (SELECT value FROM json_each(?)) RETURNING id`)
      .pluck().all(room, recipient, JSON.stringify(ids)) as number[];
  }

  addSticker(room: string, mime: string, bytes: Buffer) {
    const id = randomUUID();
    this.db.prepare('INSERT INTO custom_stickers (id, room_id, mime, content, created_at_ms) VALUES (?, ?, ?, ?, ?)')
      .run(id, room, mime, bytes, Date.now());
    return id;
  }

  sticker(room: string, id: string) {
    return this.db.prepare('SELECT mime, content FROM custom_stickers WHERE id = ? AND room_id = ?').get(id, room) as
      { mime: string; content: Buffer } | undefined;
  }
}
