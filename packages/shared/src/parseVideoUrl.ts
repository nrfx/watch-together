import type { VideoSource } from './types.js';

export type ParseVideoUrlResult =
  | { ok: true; source: VideoSource }
  | { ok: false; error: string };

const RELATIVE_MEDIA_REGEX = /^\/[A-Za-z0-9._\-/]+\.(mp4|webm|m3u8)(\?[A-Za-z0-9=&._%-]*)?$/i;

function classifyExtension(pathname: string): 'html5' | 'hls' | null {
  const lower = pathname.toLowerCase();
  if (lower.endsWith('.m3u8')) return 'hls';
  if (lower.endsWith('.mp4') || lower.endsWith('.webm')) return 'html5';
  return null;
}

/**
 * Stage 1 parser: direct .mp4 / .webm / .m3u8 URLs and local test paths.
 * Stage 2 extends this function for YouTube, VK Video, Rutube, <iframe>, and external mode.
 */
export function parseVideoUrl(input: string): ParseVideoUrlResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: 'Вставьте ссылку на видео.' };
  }

  if (RELATIVE_MEDIA_REGEX.test(trimmed) && !trimmed.includes('..')) {
    const pathname = trimmed.split('?')[0] ?? trimmed;
    const kind = classifyExtension(pathname);
    if (kind) {
      return {
        ok: true,
        source: {
          kind,
          url: trimmed,
          originalInput: trimmed,
        },
      };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Некорректная ссылка. Вставьте прямой URL на .mp4, .webm или .m3u8.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Поддерживаются только ссылки http:// и https://.',
    };
  }

  const kind = classifyExtension(parsed.pathname);
  if (!kind) {
    return {
      ok: false,
      error:
        'На этом этапе поддерживаются прямые ссылки на .mp4, .webm и .m3u8. Поддержка YouTube, VK и Rutube будет добавлена на этапе 2.',
    };
  }

  return {
    ok: true,
    source: {
      kind,
      url: parsed.toString(),
      originalInput: trimmed,
    },
  };
}
