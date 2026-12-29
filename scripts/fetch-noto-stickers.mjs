// Optional maintainer tool. The app always serves the checked-in WebP files.
import { mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import stickers from '../packages/shared/src/stickers.json' with { type: 'json' };

const dir = new URL('../apps/web/public/stickers/', import.meta.url);
await mkdir(dir, { recursive: true });
const ids = Object.keys(stickers);
async function download() {
  while (ids.length) {
    const id = ids.shift();
    const url = 'https://fonts.gstatic.com/s/e/notoemoji/latest/' + id + '/512.webp';
    try {
      const { stdout } = await promisify(execFile)('curl', ['-fsSL', '--retry', '2', url],
        { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 });
      if (stdout.toString('ascii', 8, 12) !== 'WEBP' || !stdout.includes('ANIM')) {
        throw new Error('Expected animated WebP');
      }
      await writeFile(new URL(id + '.webp', dir), stdout);
    } catch (error) {
      console.error(id, error.message);
      process.exitCode = 1;
    }
  }
}
await Promise.all(Array.from({ length: 4 }, download));
