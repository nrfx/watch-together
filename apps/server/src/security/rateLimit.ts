import plugin from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import type { IncomingMessage } from 'node:http';

export async function registerLimits(app: FastifyInstance) {
  // Installing the PWA must not consume the shared API quota.
  app.addHook('onRoute', route => {
    if (route.config && 'file' in route.config) route.config.rateLimit = {};
  });
  await app.register(plugin, {
    max: 120, timeWindow: '1 minute',
    errorResponseBuilder: () => ({ statusCode: 429, error: 'Слишком много запросов. Повторите через минуту.' }),
  });
}

export function rateLimit(count: number, interval: number) {
  const times: number[] = [];
  return (now = Date.now()) => {
    while (times.length && times[0] <= now - interval) times.shift();
    if (times.length >= count) return false;
    times.push(now);
    return true;
  };
}

// A reconnect must not reset the password or handshake budget.
export function ipLimit(count: number, trustProxy: boolean) {
  const clients = new Map<string, { until: number; used: number }>();
  return (request: IncomingMessage, now = Date.now()) => {
    const forwarded = request.headers['x-forwarded-for'];
    const ip = (trustProxy && typeof forwarded === 'string' && forwarded.split(',').at(-1)?.trim())
      || request.socket.remoteAddress || 'local';
    for (const [key, record] of clients) {
      if (record.until > now) break;
      clients.delete(key);
    }
    const record = clients.get(ip);
    if (record) return ++record.used <= count;
    if (clients.size >= 10000) return false;
    clients.set(ip, { until: now + 60000, used: 1 });
    return true;
  };
}
