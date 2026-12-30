import { expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';

it('protects the app, allows supported embeds and restricts room creation', async () => {
  const { fastify } = await buildApp(loadConfig({ SQLITE_PATH: ':memory:' }));
  try {
    const response = await fastify.inject({ url: '/api/health', headers: { origin: 'https://other.invalid' } });
    const csp = String(response.headers['content-security-policy']);
    expect(response.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain('frame-src https:');
    expect(csp.split(';')).toContain("font-src 'self'");
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).not.toContain('upgrade-insecure-requests');
    const scripts = csp.split(';').find(d => d.startsWith('script-src '));
    expect(scripts).toContain('https://www.youtube.com');
    expect(scripts).toContain('https://vkvideo.ru');
    expect(scripts).not.toMatch(/unsafe|https: |\*/);
    for (let i = 0; i < 20; i++) {
      const result = await fastify.inject({ method: 'POST', url: '/api/rooms', payload: {} });
      expect(result.statusCode).toBe(201);
    }
    expect((await fastify.inject({ method: 'POST', url: '/api/rooms', payload: {} })).statusCode).toBe(429);
    expect((await fastify.inject({ url: '/api/health' })).statusCode).toBe(200);
  } finally { await fastify.close(); }
});

it('checks origins on POST and Socket.IO, including a trusted HTTPS proxy', async () => {
  const trusted = 'https://other.example.org';
  const { fastify } = await buildApp(loadConfig({
    SQLITE_PATH: ':memory:', CORS_ORIGIN: trusted, TRUST_PROXY: 'true', MAX_PARTICIPANTS_DEFAULT: '4',
  }));
  try {
    const base = await fastify.listen({ host: '127.0.0.1', port: 0 });
    const handshake = (origin: string) => fetch(base + '/socket.io/?transport=polling&EIO=4', {
      headers: { origin, 'x-forwarded-proto': 'https' },
    });
    const create = (origin: string) => fastify.inject({
      method: 'POST', url: '/api/rooms', payload: {},
      headers: { host: 'watch.example.org', origin, 'x-forwarded-proto': 'https' },
    });
    expect((await create('https://untrusted.invalid')).statusCode).toBe(403);
    expect((await create('http://watch.example.org')).statusCode).toBe(403);
    expect((await create('https://watch.example.org')).json().maxParticipants).toBe(4);
    expect((await create(trusted)).headers['access-control-allow-origin']).toBe(trusted);
    expect((await handshake('https://untrusted.invalid')).status).toBe(403);
    expect((await handshake(base.replace('http:', 'https:'))).status).toBe(200);
    expect((await handshake(trusted)).status).toBe(200);
  } finally {
    await fastify.close();
  }
});
