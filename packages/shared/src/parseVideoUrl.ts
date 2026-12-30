import type { VideoSource } from './types.js';

export type ParseVideoUrlResult =
  | { ok: true; source: VideoSource }
  | { ok: false; error: string };

const MAX_START_SEC = 86_400 * 7;
const RELATIVE_MEDIA_REGEX =
  /^\/(?!\/)[A-Za-z0-9._\-/]+\.(mp4|webm|m3u8)(\?[A-Za-z0-9=&._%-]*)?$/i;
const IFRAME_TAG_REGEX = /<iframe\b[^>]*>/i;
const IFRAME_SRC_REGEX = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i;
const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
const VK_HOST_REGEX = /(?:^|\.)(?:vk|vkvideo)\.(?:com|ru)$/i;
const VK_OID_REGEX = /^-?\d+$/;
const VK_ID_REGEX = /^\d+$/;
const VK_PATH_VIDEO_REGEX = /\/(?:playlist\/[^/]+\/)?(?:video|clip)(-?\d+)_(\d+)/i;
const VK_Z_VIDEO_REGEX = /^(?:video|clip)(-?\d+)_(\d+)/i;
const RUTUBE_HOST_REGEX = /^(?:(?:www|m)\.)?rutube\.ru$/i;
const RUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{6,64}$/;

function classifyExtension(pathname: string): 'html5' | 'hls' | null {
  const lower = pathname.toLowerCase();
  if (lower.endsWith('.m3u8')) return 'hls';
  if (lower.endsWith('.mp4') || lower.endsWith('.webm')) return 'html5';
  return null;
}

function decodeBasicHtmlEntities(value: string): string {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&#38;', '&')
    .replaceAll('&#x26;', '&')
    .replaceAll('&#X26;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .trim();
}

export function parseStartSec(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return undefined;

  if (/^\d+(?:\.\d+)?s?$/.test(cleaned)) {
    const val = Number(cleaned.replace(/s$/, ''));
    if (Number.isFinite(val) && val > 0) {
      return Math.min(val, MAX_START_SEC);
    }
    return undefined;
  }

  const hmsMatch = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(cleaned);
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const hours = Number(hmsMatch[1] ?? 0);
    const mins = Number(hmsMatch[2] ?? 0);
    const secs = Number(hmsMatch[3] ?? 0);
    const total = hours * 3_600 + mins * 60 + secs;
    if (Number.isFinite(total) && total > 0) {
      return Math.min(total, MAX_START_SEC);
    }
  }

  return undefined;
}

function extractHashTime(hash: string): number | undefined {
  if (!hash) return undefined;
  const clean = hash.replace(/^#/, '');
  if (clean.startsWith('t=')) {
    return parseStartSec(clean.slice(2));
  }
  const params = new URLSearchParams(clean);
  return parseStartSec(params.get('t') ?? params.get('start'));
}

function parseYouTube(parsed: URL, originalInput: string): ParseVideoUrlResult | null {
  const host = parsed.hostname.toLowerCase();
  const isShort = host === 'youtu.be' || host === 'www.youtu.be';
  const isYouTube =
    isShort ||
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com' ||
    host === 'www.youtube-nocookie.com';

  if (!isYouTube) return null;

  let candidate: string | null = null;
  const segments = parsed.pathname.split('/').filter(Boolean);

  if (isShort) {
    candidate = segments[0] ?? null;
  } else if (parsed.pathname === '/watch') {
    candidate = parsed.searchParams.get('v');
  } else if (
    segments[0] === 'shorts' ||
    segments[0] === 'live' ||
    segments[0] === 'embed' ||
    segments[0] === 'v'
  ) {
    candidate = segments[1] ?? null;
  }

  if (!candidate || !YOUTUBE_ID_REGEX.test(candidate)) {
    return {
      ok: false,
      error: 'Не удалось распознать ID видео YouTube. Проверьте ссылку.',
    };
  }

  const startSec =
    parseStartSec(parsed.searchParams.get('start') ?? parsed.searchParams.get('t')) ??
    extractHashTime(parsed.hash);

  return {
    ok: true,
    source: {
      kind: 'youtube',
      url: `https://www.youtube.com/watch?v=${candidate}`,
      embedUrl: `https://www.youtube.com/embed/${candidate}`,
      videoId: candidate,
      ...(startSec !== undefined ? { startSec } : {}),
      originalInput,
    },
  };
}

function buildVkSource(
  oid: string,
  id: string,
  hash: string | undefined,
  startSec: number | undefined,
  originalInput: string,
): ParseVideoUrlResult {
  if (!VK_OID_REGEX.test(oid) || !VK_ID_REGEX.test(id)) {
    return {
      ok: false,
      error: 'Некорректные параметры видео VK (oid/id).',
    };
  }

  const cleanHash = hash?.trim() || undefined;
  const params = new URLSearchParams({
    oid,
    id,
    js_api: '1',
  });
  if (cleanHash) {
    params.set('hash', cleanHash);
  }

  return {
    ok: true,
    source: {
      kind: 'vk',
      url: `https://vkvideo.ru/video${oid}_${id}`,
      embedUrl: `https://vkvideo.ru/video_ext.php?${params.toString()}`,
      ownerId: oid,
      videoId: id,
      ...(cleanHash ? { hash: cleanHash } : {}),
      ...(startSec !== undefined ? { startSec } : {}),
      originalInput,
    },
  };
}

function parseVk(parsed: URL, originalInput: string): ParseVideoUrlResult | null {
  const host = parsed.hostname.toLowerCase();
  if (!VK_HOST_REGEX.test(host)) return null;

  const pathname = parsed.pathname.toLowerCase();
  const startSec =
    parseStartSec(parsed.searchParams.get('t') ?? parsed.searchParams.get('start')) ??
    extractHashTime(parsed.hash);
  const hashParam = parsed.searchParams.get('hash') ?? undefined;

  if (pathname === '/video_ext.php' || pathname === '/video_embed.php') {
    const oid = parsed.searchParams.get('oid');
    const id = parsed.searchParams.get('id');
    if (!oid || !id) {
      return {
        ok: false,
        error: 'В ссылке VK video_ext.php отсутствуют параметры oid или id.',
      };
    }
    return buildVkSource(oid, id, hashParam, startSec, originalInput);
  }

  const zParam = parsed.searchParams.get('z');
  if (zParam) {
    const zMatch = VK_Z_VIDEO_REGEX.exec(zParam);
    if (zMatch && zMatch[1] && zMatch[2]) {
      return buildVkSource(zMatch[1], zMatch[2], hashParam, startSec, originalInput);
    }
  }

  const pathMatch = VK_PATH_VIDEO_REGEX.exec(parsed.pathname);
  if (pathMatch && pathMatch[1] && pathMatch[2]) {
    return buildVkSource(pathMatch[1], pathMatch[2], hashParam, startSec, originalInput);
  }

  if (pathname.startsWith('/video') || pathname.startsWith('/clip')) {
    return {
      ok: false,
      error:
        'Не удалось распознать видео VK. Вставьте ссылку вида vkvideo.ru/video-123_456 или код <iframe>.',
    };
  }

  return null;
}

function parseRutube(parsed: URL, originalInput: string): ParseVideoUrlResult | null {
  if (!RUTUBE_HOST_REGEX.test(parsed.hostname)) return null;

  const segments = parsed.pathname.split('/').filter(Boolean);
  let videoId: string | null = null;
  let isPrivate = false;

  if (segments[0] === 'video' && segments[1] === 'private' && segments[2]) {
    videoId = segments[2];
    isPrivate = true;
  } else if ((segments[0] === 'video' || segments[0] === 'shorts') && segments[1]) {
    videoId = segments[1];
  } else if (segments[0] === 'play' && segments[1] === 'embed' && segments[2]) {
    videoId = segments[2];
  }

  if (!videoId) {
    return null;
  }

  if (!RUTUBE_ID_REGEX.test(videoId)) {
    return {
      ok: false,
      error: 'Некорректный идентификатор видео Rutube.',
    };
  }

  const privateKey = parsed.searchParams.get('p')?.trim() || undefined;
  if (isPrivate && !privateKey) {
    return {
      ok: false,
      error: 'Для приватного видео Rutube нужен параметр ?p= в ссылке.',
    };
  }

  const startSec =
    parseStartSec(parsed.searchParams.get('t') ?? parsed.searchParams.get('bmstart')) ??
    extractHashTime(parsed.hash);

  // Rutube private embeds require a trailing slash before ?p=.
  const embedUrl = privateKey
    ? `https://rutube.ru/play/embed/${videoId}/?p=${encodeURIComponent(privateKey)}`
    : `https://rutube.ru/play/embed/${videoId}`;

  const canonicalUrl = privateKey
    ? `https://rutube.ru/video/private/${videoId}/?p=${encodeURIComponent(privateKey)}`
    : `https://rutube.ru/video/${videoId}/`;

  return {
    ok: true,
    source: {
      kind: 'rutube',
      url: canonicalUrl,
      embedUrl,
      videoId,
      ...(privateKey ? { hash: privateKey } : {}),
      ...(startSec !== undefined ? { startSec } : {}),
      originalInput,
    },
  };
}

function extractUrlFromInput(trimmed: string): { ok: true; candidate: string } | { ok: false; error: string } {
  if (!/<iframe\b/i.test(trimmed)) {
    return { ok: true, candidate: trimmed };
  }

  const tagMatch = IFRAME_TAG_REGEX.exec(trimmed);
  if (!tagMatch) {
    return { ok: false, error: 'Не удалось прочитать код <iframe>.' };
  }
  const srcMatch = IFRAME_SRC_REGEX.exec(tagMatch[0]);
  const rawSrc = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3];
  if (!rawSrc) {
    return { ok: false, error: 'В коде <iframe> не найден атрибут src.' };
  }

  const decoded = decodeBasicHtmlEntities(rawSrc);
  if (decoded.startsWith('//')) {
    return { ok: true, candidate: `https:${decoded}` };
  }
  return { ok: true, candidate: decoded };
}

export function parseVideoUrl(input: string): ParseVideoUrlResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: 'Вставьте ссылку на видео или код <iframe>.' };
  }

  if (trimmed.length > 4096) return { ok: false, error: 'Слишком длинная ссылка или код вставки.' };
  const extracted = extractUrlFromInput(trimmed);
  if (!extracted.ok) {
    return extracted;
  }
  const candidate = extracted.candidate;

  if (RELATIVE_MEDIA_REGEX.test(candidate) && !candidate.includes('..')) {
    const pathname = candidate.split('?')[0] ?? candidate;
    const kind = classifyExtension(pathname);
    if (kind) {
      return {
        ok: true,
        source: {
          kind,
          url: candidate,
          originalInput: trimmed,
        },
      };
    }
  }

  const normalized = candidate.startsWith('//') ? `https:${candidate}` : candidate;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return {
      ok: false,
      error:
        'Некорректная ссылка. Поддерживаются YouTube, VK Видео, Rutube, .mp4/.webm/.m3u8, код <iframe> и обычные http/https ссылки.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Поддерживаются только ссылки http:// и https://.',
    };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Уберите логин и пароль из ссылки.' };
  }
  const directKind = classifyExtension(parsed.pathname);
  if (directKind) {
    return {
      ok: true,
      source: {
        kind: directKind,
        url: parsed.toString(),
        originalInput: trimmed,
      },
    };
  }

  const youtube = parseYouTube(parsed, trimmed);
  if (youtube) return youtube;

  const vk = parseVk(parsed, trimmed);
  if (vk) return vk;

  const rutube = parseRutube(parsed, trimmed);
  if (rutube) return rutube;

  return {
    ok: true,
    source: {
      kind: 'external',
      url: parsed.toString(),
      originalInput: trimmed,
    },
  };
}
