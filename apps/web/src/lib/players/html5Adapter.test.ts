import { describe, expect, it } from 'vitest';
import { Html5PlayerAdapter } from './html5Adapter';

class FakeVideoElement extends EventTarget {
  playsInline = false;
  preload = '';
  readyState = 0;
  currentTime = 0;
  duration = 60;
  paused = true;
  seeking = false;
  ended = false;
  playbackRate = 1;
  error: MediaError | null = null;
  src = '';

  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }

  pause(): void {
    this.paused = true;
  }

  load(): void {}

  removeAttribute(name: string): void {
    if (name === 'src') {
      this.src = '';
    }
  }

  canPlayType(): CanPlayTypeResult {
    return '';
  }
}

describe('Html5PlayerAdapter', () => {
  it('emits play only from native play event and uses playing only to clear buffering', () => {
    const video = new FakeVideoElement();
    const adapter = new Html5PlayerAdapter(video as unknown as HTMLVideoElement);

    const plays: number[] = [];
    const buffering: boolean[] = [];
    adapter.on('play', () => plays.push(1));
    adapter.on('buffering', (b) => buffering.push(b));

    video.dispatchEvent(new Event('playing'));
    expect(buffering).toEqual([false]);
    expect(plays).toEqual([]);

    video.dispatchEvent(new Event('play'));
    expect(plays).toEqual([1]);

    adapter.destroy();
  });

  it('ignores stalled when readyState >= 3, but reports buffering for stalled with readyState < 3 and for waiting', () => {
    const video = new FakeVideoElement();
    const adapter = new Html5PlayerAdapter(video as unknown as HTMLVideoElement);

    const buffering: boolean[] = [];
    adapter.on('buffering', (b) => buffering.push(b));

    video.readyState = 3;
    video.dispatchEvent(new Event('stalled'));
    expect(buffering).toEqual([]);

    video.readyState = 4;
    video.dispatchEvent(new Event('stalled'));
    expect(buffering).toEqual([]);

    video.readyState = 2;
    video.dispatchEvent(new Event('stalled'));
    expect(buffering).toEqual([true]);

    video.readyState = 4;
    video.dispatchEvent(new Event('waiting'));
    expect(buffering).toEqual([true, true]);

    adapter.destroy();
  });
});
