import { z } from 'zod';
import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { stickerLimit } from '@watch-together/shared';
import { stickerMime } from '../security/fileValidation.js';
import type { RoomChat } from './chatHandlers.js';

const stickerId = z.uuid();

export async function registerStickerRoutes(app: FastifyInstance, chat: Pick<RoomChat, 'repo' | 'uploadRoom' | 'announceSticker'>) {
  await app.register(multipart, { limits: { files: 1, fields: 0, fileSize: stickerLimit + 1 } });

  app.post('/api/stickers', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (request, reply) => {
    const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? '';
    const room = chat.uploadRoom(token);
    if (!room) return reply.code(403).send({ error: 'Сначала войдите в комнату.' });
    if (!request.isMultipart()) return reply.code(400).send({ error: 'Выберите файл.' });
    let bytes: Buffer | undefined;
    try {
      for await (const part of request.parts()) {
        if (part.type === 'file') bytes = await part.toBuffer();
      }
    } catch (error) {
      if (error instanceof app.multipartErrors.RequestFileTooLargeError) {
        return reply.code(413).send({ error: 'Максимальный размер — 512 КБ.' });
      }
      return reply.code(400).send({ error: 'Выберите один файл.' });
    }
    if (bytes && bytes.length > stickerLimit) return reply.code(413).send({ error: 'Максимальный размер — 512 КБ.' });
    const mime = bytes && await stickerMime(bytes);
    if (!bytes || !mime) return reply.code(400).send({ error: 'Нужен корректный файл PNG или WebP.' });
    if (chat.uploadRoom(token) !== room) return reply.code(403).send({ error: 'Подключитесь заново.' });
    const id = chat.repo.addSticker(room, mime, bytes);
    chat.announceSticker(room, id);
    return reply.code(201).send({ id });
  });

  app.get<{ Params: { id: string } }>('/api/stickers/:id', async (request, reply) => {
    const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? '';
    const room = chat.uploadRoom(token);
    if (!room) return reply.code(403).send({ error: 'Сначала войдите в комнату.' });
    const id = stickerId.safeParse(request.params.id);
    if (!id.success) return reply.code(400).send({ error: 'Некорректный код стикера.' });
    const sticker = chat.repo.sticker(room, id.data);
    if (!sticker) return reply.code(404).send({ error: 'Стикер не найден.' });
    return reply.header('X-Content-Type-Options', 'nosniff')
      .header('Vary', 'Authorization')
      .header('Cache-Control', 'private, max-age=86400')
      .type(sticker.mime).send(sticker.content);
  });
}
