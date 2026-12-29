import { describe, expect, it } from 'vitest';
import { parseStartSec, parseVideoUrl } from './parseVideoUrl.js';

describe('parseStartSec', () => {
  it('parses integer seconds, s suffix, and h/m/s timecodes', () => {
    expect(parseStartSec('90')).toBe(90);
    expect(parseStartSec('45.5s')).toBe(45.5);
    expect(parseStartSec('1h2m3s')).toBe(3_723);
    expect(parseStartSec('2m30s')).toBe(150);
    expect(parseStartSec('0')).toBeUndefined();
    expect(parseStartSec('invalid')).toBeUndefined();
  });
});

describe('parseVideoUrl (Stage 2)', () => {
  it('parses local test video paths and direct mp4/webm/m3u8 URLs', () => {
    const local = parseVideoUrl('  /test-video.mp4  ');
    expect(local.ok).toBe(true);
    if (local.ok) {
      expect(local.source.kind).toBe('html5');
      expect(local.source.url).toBe('/test-video.mp4');
    }

    const mp4 = parseVideoUrl('https://cdn.example.com/movie.mp4?exp=123');
    expect(mp4.ok && mp4.source.kind).toBe('html5');

    const webm = parseVideoUrl('https://cdn.example.com/clip.WEBM');
    expect(webm.ok && webm.source.kind).toBe('html5');

    const hls = parseVideoUrl('https://cdn.example.com/live/master.m3u8?k=1');
    expect(hls.ok && hls.source.kind).toBe('hls');
  });

  it('parses all YouTube URL formats and timecodes', () => {
    const cases: Array<[string, string, number | undefined]> = [
      ['https://www.youtube.com/watch?v=M7lc1UVf-VE', 'M7lc1UVf-VE', undefined],
      ['https://youtu.be/M7lc1UVf-VE?t=90', 'M7lc1UVf-VE', 90],
      ['https://m.youtube.com/shorts/dQw4w9WgXcQ?t=1m5s', 'dQw4w9WgXcQ', 65],
      ['https://music.youtube.com/watch?v=dQw4w9WgXcQ&start=42', 'dQw4w9WgXcQ', 42],
      ['https://www.youtube.com/live/jfKfPfyJRdk', 'jfKfPfyJRdk', undefined],
      ['https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?start=15', 'M7lc1UVf-VE', 15],
      ['https://www.youtube.com/v/M7lc1UVf-VE#t=1h2m3s', 'M7lc1UVf-VE', 3_723],
    ];

    for (const [input, expectedId, expectedStart] of cases) {
      const res = parseVideoUrl(input);
      expect(res.ok, input).toBe(true);
      if (res.ok) {
        expect(res.source.kind).toBe('youtube');
        expect(res.source.videoId).toBe(expectedId);
        expect(res.source.embedUrl).toBe(`https://www.youtube.com/embed/${expectedId}`);
        expect(res.source.startSec).toBe(expectedStart);
      }
    }

    const bad = parseVideoUrl('https://www.youtube.com/watch?v=short');
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error).toContain('YouTube');
    }
  });

  it('parses VK Video URLs, ?z=, clips, playlists, and iframe with hash preservation', () => {
    const iframe =
      '<iframe src="https://vkvideo.ru/video_ext.php?oid=-22822305&amp;id=456241864&amp;hash=abc123def&amp;hd=2" width="853" height="480" onload="alert(1)" allow="autoplay"></iframe>';
    const fromIframe = parseVideoUrl(iframe);
    expect(fromIframe.ok).toBe(true);
    if (fromIframe.ok) {
      expect(fromIframe.source.kind).toBe('vk');
      expect(fromIframe.source.ownerId).toBe('-22822305');
      expect(fromIframe.source.videoId).toBe('456241864');
      expect(fromIframe.source.hash).toBe('abc123def');
      expect(fromIframe.source.embedUrl).toBe(
        'https://vkvideo.ru/video_ext.php?oid=-22822305&id=456241864&js_api=1&hash=abc123def',
      );
    }

    const protoRelIframe =
      "<iframe src='//vk.com/video_ext.php?oid=12345&amp;id=67890&amp;hash=xyz'></iframe>";
    const fromProtoRel = parseVideoUrl(protoRelIframe);
    expect(fromProtoRel.ok).toBe(true);
    if (fromProtoRel.ok) {
      expect(fromProtoRel.source.embedUrl).toBe(
        'https://vkvideo.ru/video_ext.php?oid=12345&id=67890&js_api=1&hash=xyz',
      );
    }

    const canonical = parseVideoUrl('https://vkvideo.ru/video-123456_789012?t=12');
    expect(canonical.ok).toBe(true);
    if (canonical.ok) {
      expect(canonical.source.kind).toBe('vk');
      expect(canonical.source.ownerId).toBe('-123456');
      expect(canonical.source.videoId).toBe('789012');
      expect(canonical.source.startSec).toBe(12);
      expect(canonical.source.embedUrl).toContain('js_api=1');
    }

    const zUrl = parseVideoUrl('https://vk.com/club123?z=video-123_456%2Fpl_wall_-123');
    expect(zUrl.ok && zUrl.source.kind).toBe('vk');
    if (zUrl.ok) {
      expect(zUrl.source.ownerId).toBe('-123');
      expect(zUrl.source.videoId).toBe('456');
    }

    const clipUrl = parseVideoUrl('https://vk.ru/playlist/-12_1/clip-12_34');
    expect(clipUrl.ok && clipUrl.source.kind).toBe('vk');
    if (clipUrl.ok) {
      expect(clipUrl.source.ownerId).toBe('-12');
      expect(clipUrl.source.videoId).toBe('34');
    }

    const badVk = parseVideoUrl('https://vkvideo.ru/video_ext.php?oid=abc&id=1');
    expect(badVk.ok).toBe(false);
  });

  it('parses Rutube public, shorts, private (?p= with trailing slash), and iframe codes', () => {
    const pub = parseVideoUrl('https://rutube.ru/video/c6cc4d620b1d4338901770a44b3e82f4/?t=30');
    expect(pub.ok).toBe(true);
    if (pub.ok) {
      expect(pub.source.kind).toBe('rutube');
      expect(pub.source.videoId).toBe('c6cc4d620b1d4338901770a44b3e82f4');
      expect(pub.source.embedUrl).toBe(
        'https://rutube.ru/play/embed/c6cc4d620b1d4338901770a44b3e82f4',
      );
      expect(pub.source.startSec).toBe(30);
    }

    const shorts = parseVideoUrl('https://rutube.ru/shorts/abc123def456/');
    expect(shorts.ok && shorts.source.embedUrl).toBe('https://rutube.ru/play/embed/abc123def456');

    const priv = parseVideoUrl(
      'https://rutube.ru/video/private/c6cc4d620b1d4338901770a44b3e82f4/?p=secretKey123',
    );
    expect(priv.ok).toBe(true);
    if (priv.ok) {
      expect(priv.source.kind).toBe('rutube');
      expect(priv.source.hash).toBe('secretKey123');
      expect(priv.source.embedUrl).toBe(
        'https://rutube.ru/play/embed/c6cc4d620b1d4338901770a44b3e82f4/?p=secretKey123',
      );
    }

    const privIframe = parseVideoUrl(
      '<iframe width="720" height="405" src="https://rutube.ru/play/embed/c6cc4d620b1d4338901770a44b3e82f4/?p=key99&amp;t=15" allow="autoplay"></iframe>',
    );
    expect(privIframe.ok).toBe(true);
    if (privIframe.ok) {
      expect(privIframe.source.hash).toBe('key99');
      expect(privIframe.source.startSec).toBe(15);
      expect(privIframe.source.embedUrl).toBe(
        'https://rutube.ru/play/embed/c6cc4d620b1d4338901770a44b3e82f4/?p=key99',
      );
    }

    const privNoKey = parseVideoUrl(
      'https://rutube.ru/video/private/c6cc4d620b1d4338901770a44b3e82f4/',
    );
    expect(privNoKey.ok).toBe(false);
  });

  it('falls back to external mode for unknown http/https sites', () => {
    const ext = parseVideoUrl('https://vimeo.com/123456789');
    expect(ext.ok).toBe(true);
    if (ext.ok) {
      expect(ext.source.kind).toBe('external');
      expect(ext.source.url).toBe('https://vimeo.com/123456789');
    }
  });

  it('rejects empty, unsafe schemes, path traversal, and malicious iframe inputs', () => {
    expect(parseVideoUrl('   ').ok).toBe(false);
    expect(parseVideoUrl('javascript:alert(1)').ok).toBe(false);
    expect(parseVideoUrl('data:video/mp4;base64,AAAA').ok).toBe(false);
    expect(parseVideoUrl('file:///etc/passwd.mp4').ok).toBe(false);
    expect(parseVideoUrl('/../secret.mp4').ok).toBe(false);
    expect(parseVideoUrl('<iframe src="javascript:alert(1)"></iframe>').ok).toBe(false);
    expect(parseVideoUrl('<iframe srcdoc="<script>alert(1)</script>"></iframe>').ok).toBe(false);
    expect(parseVideoUrl('<iframe></iframe>').ok).toBe(false);
  });
});
