import { describe, expect, it, vi } from 'vitest';
import type { VideoSource } from '@watch-together/shared';
import type {
  PlayerAdapter,
  PlayerEventMap,
  PlayerEventName,
} from './types';
import {
  createLazyPlayerAdapter,
  resolveAdapterFamily,
  type LazyPlayerLoaders,
} from './createPlayerAdapter';

class MockConcreteAdapter implements PlayerAdapter {
  readonly name: string;
  time = 0;
  duration = 100;
  destroyed = false;
  loadedSources: VideoSource[] = [];
  #listeners = new Map<PlayerEventName, Set<Function>>();

  constructor(name: string) {
    this.name = name;
  }

  async load(source: VideoSource): Promise<void> {
    this.loadedSources.push(source);
  }

  async play(): Promise<void> {}
  pause(): void {}
  seek(sec: number): void {
    this.time = sec;
  }
  getTime(): number {
    return this.time;
  }
  getDuration(): number {
    return this.duration;
  }
  getPlaybackState() {
    return { paused: true, readyState: 4, playbackRate: 1, seeking: false };
  }
  on<K extends PlayerEventName>(event: K, cb: PlayerEventMap[K]): () => void {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    set.add(cb);
    return () => set.delete(cb);
  }
  emit<K extends PlayerEventName>(
    event: K,
    ...args: Parameters<PlayerEventMap[K]>
  ): void {
    for (const cb of this.#listeners.get(event) ?? []) {
      cb(...args);
    }
  }
  destroy(): void {
    this.destroyed = true;
    this.#listeners.clear();
  }
}

describe('createLazyPlayerAdapter', () => {
  it('maps VideoSourceKind values to expected adapter families', () => {
    expect(resolveAdapterFamily('html5')).toBe('html5');
    expect(resolveAdapterFamily('hls')).toBe('html5');
    expect(resolveAdapterFamily('youtube')).toBe('youtube');
    expect(resolveAdapterFamily('vk')).toBe('vk');
    expect(resolveAdapterFamily('rutube')).toBe('rutube');
    expect(resolveAdapterFamily('external')).toBeNull();
  });

  it('loads adapters lazily, destroys previous adapter on family switch, and preserves event subscriptions', async () => {
    const html5 = new MockConcreteAdapter('html5');
    const yt = new MockConcreteAdapter('youtube');
    const vk = new MockConcreteAdapter('vk');
    const rutube = new MockConcreteAdapter('rutube');

    const loaders: LazyPlayerLoaders = {
      html5: vi.fn(async () => html5),
      youtube: vi.fn(async () => yt),
      vk: vi.fn(async () => vk),
      rutube: vi.fn(async () => rutube),
    };

    const adapter = createLazyPlayerAdapter(
      {
        getVideoElement: () => ({}) as HTMLVideoElement,
        getEmbedContainer: () => ({}) as HTMLElement,
      },
      loaders,
    );

    const seeks: number[] = [];
    adapter.on('seek', (t) => seeks.push(t));

    // Load html5, then hls -> reuses html5 adapter instance without calling loader twice.
    await adapter.load({
      kind: 'html5',
      url: '/test-video.mp4',
      originalInput: '/test-video.mp4',
    });
    await adapter.load({
      kind: 'hls',
      url: 'https://cdn.example.com/stream.m3u8',
      originalInput: 'https://cdn.example.com/stream.m3u8',
    });
    expect(loaders.html5).toHaveBeenCalledTimes(1);
    expect(loaders.youtube).not.toHaveBeenCalled();
    html5.emit('seek', 12);
    expect(seeks).toEqual([12]);

    // Switch to YouTube -> destroys html5, loads youtube, rebinds seek listener.
    await adapter.load({
      kind: 'youtube',
      url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
      embedUrl: 'https://www.youtube.com/embed/M7lc1UVf-VE',
      videoId: 'M7lc1UVf-VE',
      originalInput: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
    });
    expect(html5.destroyed).toBe(true);
    expect(loaders.youtube).toHaveBeenCalledTimes(1);
    yt.emit('seek', 25);
    expect(seeks).toEqual([12, 25]);

    // Switch to external -> destroys youtube without loading any other adapter.
    await adapter.load({
      kind: 'external',
      url: 'https://vimeo.com/123',
      originalInput: 'https://vimeo.com/123',
    });
    expect(yt.destroyed).toBe(true);
    expect(loaders.vk).not.toHaveBeenCalled();
    expect(loaders.rutube).not.toHaveBeenCalled();

    adapter.destroy();
  });

  it('forwards optional onDebug callback to the vk adapter loader', async () => {
    const vk = new MockConcreteAdapter('vk');
    const vkLoader = vi.fn(async (_container: HTMLElement, _onDebug?: unknown) => vk);
    const onDebug = vi.fn();

    const loaders: LazyPlayerLoaders = {
      html5: vi.fn(async () => new MockConcreteAdapter('html5')),
      youtube: vi.fn(async () => new MockConcreteAdapter('youtube')),
      vk: vkLoader as unknown as LazyPlayerLoaders['vk'],
      rutube: vi.fn(async () => new MockConcreteAdapter('rutube')),
    };

    const container = {} as HTMLElement;
    const adapter = createLazyPlayerAdapter(
      {
        getVideoElement: () => ({}) as HTMLVideoElement,
        getEmbedContainer: () => container,
        onDebug,
      } as never,
      loaders,
    );

    await adapter.load({
      kind: 'vk',
      url: 'https://vkvideo.ru/video-123_456',
      embedUrl: 'https://vkvideo.ru/video_ext.php?oid=-123&id=456&hash=abc',
      ownerId: '-123',
      videoId: '456',
      hash: 'abc',
      originalInput: 'https://vkvideo.ru/video-123_456',
    });

    expect(vkLoader).toHaveBeenCalledWith(container, onDebug);
    adapter.destroy();
  });
});
