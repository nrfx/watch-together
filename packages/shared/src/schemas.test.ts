import { parseVideoUrl } from './parseVideoUrl.js';
import { describe, expect, it } from 'vitest';
import {
  createRoomSchema,
  roomJoinSchema,
  syncCommandSchema,
  videoSourceSchema,
} from './schemas.js';

describe('Zod v4 shared schemas', () => {
  it('applies default maxParticipants = 2', () => {
    const parsed = createRoomSchema.parse({});
    expect(parsed.maxParticipants).toBe(2);
  });

  it('rejects roomId shorter than 16 characters with Russian error issue', () => {
    const result = roomJoinSchema.safeParse({
      roomId: 'short-id',
      clientId: 'client-123456',
      name: 'Анна',
      avatar: '🦊',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain('16');
    }
  });

  it('accepts valid local and https video sources and rejects javascript:', () => {
    expect(
      videoSourceSchema.safeParse({
        kind: 'html5',
        url: '/test-video.mp4',
        originalInput: '/test-video.mp4',
      }).success,
    ).toBe(true);

    expect(
      videoSourceSchema.safeParse({
        kind: 'hls',
        url: 'https://example.com/stream.m3u8?token=abc',
        originalInput: 'https://example.com/stream.m3u8?token=abc',
      }).success,
    ).toBe(true);

    expect(
      videoSourceSchema.safeParse({
        kind: 'html5',
        url: 'javascript:alert(1)',
        originalInput: 'javascript:alert(1)',
      }).success,
    ).toBe(false);

    expect(
      videoSourceSchema.safeParse({
        kind: 'html5',
        url: '/../../etc/passwd.mp4',
        originalInput: '/../../etc/passwd.mp4',
      }).success,
    ).toBe(false);
  });

  it('validates discriminated syncCommand payloads', () => {
    expect(
      syncCommandSchema.safeParse({ type: 'play', baseSeq: 3, positionSec: 15 })
        .success,
    ).toBe(true);
    expect(
      syncCommandSchema.safeParse({ type: 'seek', baseSeq: 1 }).success,
    ).toBe(false);
    expect(
      syncCommandSchema.safeParse({ type: 'rate', baseSeq: 1, rate: 10 })
        .success,
    ).toBe(false);
  });
});

it('accepts only known manual actions and canonical player sources', () => {
  const action = { type: 'manual', action: 'start', baseSeq: 0 };
  expect(syncCommandSchema.safeParse(action).success).toBe(true);
  expect(syncCommandSchema.safeParse({ ...action, action: 'unknown' }).success).toBe(false);
  for (const url of ['https://example.org/movie', 'https://name:password@example.org/video', '/test-video.mp4']) {
    const source = { kind: 'external', url, originalInput: url };
    const load = (fields: object) => syncCommandSchema.safeParse({ type: 'load', baseSeq: 0, source: { ...source, ...fields } });
    expect(load({}).success).toBe(url === 'https://example.org/movie');
    expect(load({ kind:'vk', embedUrl: 'https://example.org/video' }).success).toBe(false);
  }
});

it('rebuilds provider iframe URLs from the original link on the server', () => {
  const link = 'https://www.youtube.com/watch?v=abcdefghijk';
  const parsed = parseVideoUrl(link);
  if (!parsed.ok) throw Error(parsed.error);
  const command = syncCommandSchema.parse({
    type: 'load', baseSeq: 0,
    source: { ...parsed.source, embedUrl: 'https://example.org/other' },
  });
  expect(command).toMatchObject({ type: 'load', source: parsed.source });
});

it('normalizes protocol-relative media to HTTPS instead of treating it as local', () => {
  expect(parseVideoUrl('//example.org/a.mp4')).toMatchObject({
    ok: true, source: { kind: 'html5', url: 'https://example.org/a.mp4' },
  });
});
