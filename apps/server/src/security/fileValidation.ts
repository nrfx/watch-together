import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { stickerLimit } from '@watch-together/shared';

export async function stickerMime(data: Buffer) {
  if (!data.length || data.length > stickerLimit) return null;
  try {
    const type = await fileTypeFromBuffer(data);
    if (type?.mime !== 'image/png' && type?.mime !== 'image/webp') return null;
    // Decode the pixels too. Bound the total decoded area, including animation frames.
    const image = sharp(data, { animated: true, failOn: 'warning', limitInputPixels: 32 * 1024 * 1024 });
    const meta = await image.metadata();
    if (meta.format !== type.ext || meta.width * meta.height > 32 * 1024 * 1024) return null;
    await image.resize({ width: 1, height: 1, fit: 'fill' }).raw().toBuffer();
    return type.mime;
  } catch {
    return null;
  }
}
