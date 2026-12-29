import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { stickerLimit } from '@watch-together/shared';
import { stickerMime } from './fileValidation.js';

describe('sticker validation', () => {
  const image = sharp({ create: { width: 10, height: 10, channels: 4, background: 'orange' } });
  it('accepts real PNG and WebP files', async () => {
    expect(await stickerMime(await image.clone().png().toBuffer())).toBe('image/png');
    expect(await stickerMime(await image.clone().webp().toBuffer())).toBe('image/webp');
  });
  it('rejects disguised, corrupt and oversized files', async () => {
    const png = await image.clone().png().toBuffer();
    const files = [Buffer.from('<svg></svg>'), Buffer.from('<html>'), Buffer.from('MZ'),
      await image.clone().jpeg().toBuffer(), png.subarray(0, 40), Buffer.concat([png, Buffer.alloc(stickerLimit)])];
    for (const file of files) expect(await stickerMime(file)).toBeNull();
  });
});
