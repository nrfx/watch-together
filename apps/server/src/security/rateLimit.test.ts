import type { IncomingMessage } from 'node:http';
import { expect, it } from 'vitest';
import { ipLimit } from './rateLimit.js';

it('keeps attempts across reconnects and trusts only the last hop when configured', () => {
  const request = (forwarded: string) => ({
    headers: { 'x-forwarded-for': forwarded },
    socket: { remoteAddress: '127.0.0.1' },
  }) as IncomingMessage;
  const direct = ipLimit(1, false);
  expect(direct(request('192.0.2.1'), 0)).toBe(true);
  expect(direct(request('192.0.2.2'), 1)).toBe(false);
  const proxied = ipLimit(1, true);
  expect(proxied(request('192.0.2.1'), 0)).toBe(true);
  expect(proxied(request('192.0.2.2, 192.0.2.1'), 1)).toBe(false);
  expect(proxied(request('192.0.2.2'), 2)).toBe(true);
  expect(proxied(request('192.0.2.1'), 60000)).toBe(true);
});
