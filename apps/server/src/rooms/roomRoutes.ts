import type { FastifyInstance } from 'fastify';
import {
  createRoomSchema,
  roomIdParamSchema,
  verifyPasswordSchema,
} from '@watch-together/shared';
import { hashPassword, verifyPassword } from '../security/password.js';
import { createInitialRoomState } from '../sync/syncEngine.js';
import type { RoomRepository } from './roomRepository.js';
import type { RoomManager } from './roomManager.js';

export async function registerRoomRoutes(
  fastify: FastifyInstance,
  deps: { repository: RoomRepository; manager: RoomManager; maxParticipantsDefault: number },
): Promise<void> {
  const createSchema = createRoomSchema.extend({
    maxParticipants: createRoomSchema.shape.maxParticipants.unwrap().default(deps.maxParticipantsDefault),
  });

  fastify.get('/api/health', async () => {
    return { ok: true, node: process.version };
  });

  fastify.post('/api/rooms', {
    bodyLimit: 4096,
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const parsed = createSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Некорректные данные комнаты.',
      });
    }

    const password = parsed.data.password?.trim() ?? '';
    const passwordHash = password ? await hashPassword(password) : null;
    const nowMs = Date.now();
    const room = deps.repository.createRoom({
      maxParticipants: parsed.data.maxParticipants,
      passwordHash,
      initialState: createInitialRoomState(nowMs),
      nowMs,
    });

    return reply.status(201).send({
      roomId: room.id,
      hasPassword: room.passwordHash !== null,
      maxParticipants: room.maxParticipants,
    });
  });

  fastify.get('/api/rooms/:roomId', async (request, reply) => {
    const paramsParsed = roomIdParamSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      return reply.status(400).send({
        ok: false,
        error: paramsParsed.error.issues[0]?.message ?? 'Некорректный код комнаты.',
      });
    }

    const meta = deps.manager.getRoomMeta(paramsParsed.data.roomId);
    if (!meta) {
      return reply.status(404).send({
        ok: false,
        error: 'Комната не найдена.',
      });
    }

    return meta;
  });

  fastify.post(
    '/api/rooms/:roomId/verify',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: {
          max: 15,
          timeWindow: '1 minute',
        },
      },
    },
    async (request, reply) => {
      const paramsParsed = roomIdParamSchema.safeParse(request.params);
      if (!paramsParsed.success) {
        return reply.status(400).send({
          ok: false,
          error: paramsParsed.error.issues[0]?.message ?? 'Некорректный код комнаты.',
        });
      }

      const bodyParsed = verifyPasswordSchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return reply.status(400).send({
          ok: false,
          error: bodyParsed.error.issues[0]?.message ?? 'Введите пароль.',
        });
      }

      const record = deps.manager.getPasswordHash(paramsParsed.data.roomId);
      if (!record.exists) {
        return reply.status(404).send({
          ok: false,
          error: 'Комната не найдена.',
        });
      }

      if (!record.passwordHash) {
        return { ok: true };
      }

      const valid = await verifyPassword(
        bodyParsed.data.password,
        record.passwordHash,
      );
      if (!valid) {
        return reply.status(401).send({
          ok: false,
          error: 'Неверный пароль комнаты.',
        });
      }

      return { ok: true };
    },
  );
}
