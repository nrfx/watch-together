import { describe, expect, it } from 'vitest';
import { parseVideoUrl } from './parseVideoUrl.js';

describe('parseVideoUrl (Stage 1)', () => {
  it('parses local test video path', () => {
    const res = parseVideoUrl('  /test-video.mp4  ');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.source.kind).toBe('html5');
      expect(res.source.url).toBe('/test-video.mp4');
    }
  });

  it('parses direct mp4, webm, and m3u8 URLs with query strings', () => {
    const mp4 = parseVideoUrl('https://cdn.example.com/movie.mp4?exp=123');
    expect(mp4.ok && mp4.source.kind).toBe('html5');

    const webm = parseVideoUrl('https://cdn.example.com/clip.WEBM');
    expect(webm.ok && webm.source.kind).toBe('html5');

    const hls = parseVideoUrl('https://cdn.example.com/live/master.m3u8?k=1');
    expect(hls.ok && hls.source.kind).toBe('hls');
  });

  it('rejects empty, unsafe, and path-traversal inputs', () => {
    expect(parseVideoUrl('   ').ok).toBe(false);
    expect(parseVideoUrl('javascript:alert(1)').ok).toBe(false);
    expect(parseVideoUrl('data:video/mp4;base64,AAAA').ok).toBe(false);
    expect(parseVideoUrl('/../secret.mp4').ok).toBe(false);
    expect(parseVideoUrl('file:///etc/passwd.mp4').ok).toBe(false);
  });

  it('returns clear Russian error for non-direct links on Stage 1', () => {
    const res = parseVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('этапе 2');
    }
  });
});
