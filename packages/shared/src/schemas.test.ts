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
