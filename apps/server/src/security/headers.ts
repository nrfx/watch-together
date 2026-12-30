import type { IncomingMessage } from 'node:http';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import type { FastifyInstance } from 'fastify';
import type { ServerConfig } from '../config.js';

export function acceptsOrigin(request: IncomingMessage, origins: string[], trustProxy: boolean) {
  const { origin, host } = request.headers;
  if (!origin || origins.includes(origin)) return true;
  const secure = ('encrypted' in request.socket && request.socket.encrypted) ||
    (trustProxy && request.headers['x-forwarded-proto'] === 'https');
  return origin === (secure ? 'https://' : 'http://') + host;
}

export async function registerHeaders(app: FastifyInstance, config: ServerConfig) {
  const origins = (config.corsOrigin ?? '').split(',').map(s => s.trim()).filter(Boolean);
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'none'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        scriptSrc: ["'self'", 'https://www.youtube.com', 'https://vkvideo.ru', 'https://vk.com', 'https://vk.ru'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        // Unknown HTTPS sites are allowed only as sandboxed frames in the UI.
        frameSrc: ['https:'],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'https:', 'blob:'],
        connectSrc: ["'self'", 'ws:', 'wss:', 'https:'],
        workerSrc: ["'self'", 'blob:'],
        manifestSrc: ["'self'"],
      },
    },
    frameguard: { action: 'deny' },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
  await app.register(cors, { origin: origins });
  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'POST' && !acceptsOrigin(request.raw, origins, config.trustProxy)) {
      return reply.code(403).send({ error: 'Запрос с этого сайта запрещён.' });
    }
  });
  return origins;
}
