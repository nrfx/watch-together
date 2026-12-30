import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import { registerHeaders, acceptsOrigin } from './security/headers.js';
import { registerLimits, ipLimit } from './security/rateLimit.js';
import fastifyStatic from '@fastify/static';
import { Server } from 'socket.io';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@watch-together/shared';
import type { ServerConfig } from './config.js';
import { openSqliteDatabase } from './db/sqlite.js';
import { runMigrations } from './db/migrations.js';
import { RoomRepository } from './rooms/roomRepository.js';
import { RoomManager } from './rooms/roomManager.js';
import { registerRoomRoutes } from './rooms/roomRoutes.js';
import { ChatRepository } from './chat/chatRepository.js';
import { RoomChat } from './chat/chatHandlers.js';
import { registerStickerRoutes } from './chat/stickerRoutes.js';
import { registerSocketHandlers } from './sync/socketHandlers.js';

export async function buildApp(config: ServerConfig) {
  const fastify = Fastify({
    logger: true,
    trustProxy: config.trustProxy ? (_address: string, hop: number) => hop === 0 : false,
  });
  const origins = await registerHeaders(fastify, config);
  await registerLimits(fastify);

  const db = openSqliteDatabase(config.sqlitePath);
  runMigrations(db);
  const repository = new RoomRepository(db);
  const manager = new RoomManager(repository);

  await registerRoomRoutes(fastify, { repository, manager, maxParticipantsDefault: config.maxParticipantsDefault });

  const allowHandshake = ipLimit(90, config.trustProxy);
  const io = new Server<
    ClientToServerEvents,
    ServerToClientEvents,
    Record<string, never>,
    { roomId?: string; clientId?: string }
  >(fastify.server, {
    path: '/socket.io',
    cors: { origin: origins },
    maxHttpBufferSize: 64 * 1024,
    allowRequest(request, accept) {
      const allowed = acceptsOrigin(request, origins, config.trustProxy) && allowHandshake(request);
      accept(null, allowed);
    },
  });

  const chat = new RoomChat(io, manager, new ChatRepository(db));
  await registerStickerRoutes(fastify, chat);
  registerSocketHandlers(io, manager, chat, ipLimit(15, config.trustProxy));

  const webDistExists = fs.existsSync(path.join(config.webDistDir, 'index.html'));
  if (webDistExists) {
    await fastify.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: '/',
      wildcard: false,
    });

    fastify.setNotFoundHandler((request, reply) => {
      if (
        request.method === 'GET' &&
        !request.url.startsWith('/api/') &&
        !request.url.startsWith('/socket.io/')
      ) {
        return reply.sendFile('index.html');
      }
      return reply.status(404).send({ ok: false, error: 'Не найдено.' });
    });
  }

  fastify.addHook('onClose', async () => {
    manager.pauseAllRooms();
    io.close();
    db.close();
  });

  return { fastify, io, db, repository, manager };
}
