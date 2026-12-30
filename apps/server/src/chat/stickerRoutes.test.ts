import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { stickerLimit } from '@watch-together/shared';
import { openSqliteDatabase } from '../db/sqlite.js';
import { runMigrations } from '../db/migrations.js';
import { RoomRepository } from '../rooms/roomRepository.js';
import { createInitialRoomState } from '../sync/syncEngine.js';
import { ChatRepository } from './chatRepository.js';
import { registerStickerRoutes } from './stickerRoutes.js';

describe('sticker routes', () => {
  let app: ReturnType<typeof Fastify>;
  let db: ReturnType<typeof openSqliteDatabase>;
  beforeEach(async () => {
    app = Fastify();
    db = openSqliteDatabase(':memory:');
    runMigrations(db);
    const rooms = new RoomRepository(db);
    const tokens = new Map(['first', 'second'].map(token => [token, rooms.createRoom({
      initialState: createInitialRoomState(0), passwordHash: null, maxParticipants: 2,
    }).id]));
    await registerStickerRoutes(app, {
      repo: new ChatRepository(db),
      uploadRoom: token => tokens.get(token),
      announceSticker: () => {},
    });
  });
  afterEach(async () => {
    await app.close();
    db.close();
  });

  function upload(file: Buffer, token = 'first') {
    return app.inject({
      method: 'POST', url: '/api/stickers',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'multipart/form-data; boundary=example' },
      payload: Buffer.concat([
        Buffer.from('--example\r\nContent-Disposition: form-data; name="sticker"; filename="test.png"\r\nContent-Type: image/png\r\n\r\n'),
        file, Buffer.from('\r\n--example--\r\n'),
      ]),
    });
  }

  it('rejects unauthorized uploads, disguised HTML and payloads over 512 KiB', async () => {
    expect((await upload(Buffer.from('test'), 'invalid')).statusCode).toBe(403);
    expect((await upload(Buffer.from('<html>'))).statusCode).toBe(400);
    expect((await upload(Buffer.alloc(stickerLimit + 1))).statusCode).toBe(413);
    expect((await upload(Buffer.alloc(stickerLimit * 2))).statusCode).toBe(413);
  });

  it('rejects invalid sticker IDs before querying storage', async () => {
    const response = await app.inject({
      url: '/api/stickers/invalid', headers: { authorization: 'Bearer first' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('serves verified WebP only in the uploading room with the detected MIME type', async () => {
    const bytes = await sharp({ create: { width: 4, height: 4, channels: 4, background: 'red' } })
      .webp().toBuffer();
    const response = await upload(bytes);
    expect(response.statusCode).toBe(201);
    const url = '/api/stickers/' + response.json().id;
    const get = (token: string) => app.inject({ url, headers: { authorization: 'Bearer ' + token } });
    expect((await get('bad')).statusCode).toBe(403);
    expect((await get('second')).statusCode).toBe(404);
    const image = await get('first');
    expect(image.headers['content-type']).toBe('image/webp');
    expect(image.headers['x-content-type-options']).toBe('nosniff');
    expect(image.rawPayload).toEqual(bytes);
  });
});
