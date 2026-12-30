import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chatSendSchema, historyPageSize, reactionSchema } from '@watch-together/shared';
import { runMigrations } from '../db/migrations.js';
import { openSqliteDatabase } from '../db/sqlite.js';
import { RoomRepository } from '../rooms/roomRepository.js';
import { createInitialRoomState } from '../sync/syncEngine.js';
import { ChatRepository } from './chatRepository.js';
import { rateLimit } from '../security/rateLimit.js';

describe('room chat', () => {
  let db: ReturnType<typeof openSqliteDatabase>;
  let repo: ChatRepository;
  let a: string;
  let b: string;
  const sender = { id: 'alice', name: 'Алиса', avatar: '🦊' };
  const msg = { kind: 'text', body: 'Привет!', clientMsgId: randomUUID() } as const;

  beforeEach(() => {
    db = openSqliteDatabase(':memory:');
    runMigrations(db);
    const rooms = new RoomRepository(db);
    const create = () => rooms.createRoom({
      maxParticipants: 2, passwordHash: null, initialState: createInitialRoomState(0),
    }).id;
    a = create();
    b = create();
    repo = new ChatRepository(db);
  });
  afterEach(() => { db.close(); });

  it('deduplicates retries, isolates rooms and persists only peer receipts', () => {
    const saved = repo.save(a, sender, msg)!;
    const ids = [saved.message.id];
    expect(repo.save(a, sender, msg)).toEqual({ ...saved, inserted: false });
    expect(repo.history(b).messages).toEqual([]);
    expect(repo.receive(a, sender.id, ids)).toEqual([]);
    expect(repo.receive(b, 'bob', ids)).toEqual([]);
    expect(repo.receive(a, 'bob', ids)).toEqual(ids);
    expect(repo.receive(a, 'bob', ids)).toEqual([]);
    runMigrations(db);
    expect(new ChatRepository(db).history(a).messages).toEqual([{ ...saved.message, delivered: true }]);
  });

  it('paginates without gaps and never acknowledges system messages', () => {
    const first = repo.save(a, sender, { kind: 'system', body: 'пауза' })!.message;
    for (let i = 0; i < historyPageSize; i++) repo.save(a, sender, { ...msg, clientMsgId: randomUUID() });
    const page = repo.history(a);
    expect(page.more).toBe(true);
    expect(page.messages).toHaveLength(historyPageSize);
    expect(repo.history(a, page.messages[0].id)).toMatchObject({ more: false, messages: [first] });
    expect(repo.receive(a, 'bob', [first.id])).toEqual([]);
  });

  it('restricts custom stickers to their room', () => {
    const body = repo.addSticker(a, 'image/png', Buffer.from('test'));
    const sticker = { ...msg, kind: 'sticker' as const, body };
    expect(repo.save(b, sender, sticker)).toBeNull();
    expect(repo.save(a, sender, sticker)?.message.body).toBe(body);
    expect(repo.history(a).custom).toEqual([body]);
    expect(repo.history(b).custom).toEqual([]);
  });

  it('rejects invalid text, untrusted sticker paths and unknown reactions', () => {
    for (const body of [' ', 'x'.repeat(2001)]) {
      expect(chatSendSchema.safeParse({ ...msg, body }).success).toBe(false);
    }
    for (const body of ['../test', 'constructor', 'https://example.com/image.png']) {
      expect(chatSendSchema.safeParse({ ...msg, body, kind: 'sticker' }).success).toBe(false);
    }
    expect(reactionSchema.safeParse('<svg>').success).toBe(false);
  });

  it('limits bursts within a rolling window', () => {
    const allow = rateLimit(2, 1000);
    expect([allow(0), allow(100), allow(999), allow(1000), allow(1001)]).toEqual([true, true, false, true, false]);
  });
});
