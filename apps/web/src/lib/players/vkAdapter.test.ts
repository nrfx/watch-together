import type { VideoSource } from '@watch-together/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerError, PlayerPlaybackState } from './types';
import {
  VkPlayerAdapter,
  type VkApiFactory,
  type VkEventPayload,
  type VkPlayerLike,
} from './vkAdapter';

type VkHandler = (payload?: VkEventPayload) => void;

class FakeElement extends EventTarget {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  src = '';
  async = false;

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'src') {
      this.src = value;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeVkPlayer implements VkPlayerLike {
  readonly iframe: FakeElement;
  readonly handlers = new Map<string, Set<VkHandler>>();
  readonly playSpy = vi.fn<() => void>();
  readonly pauseSpy = vi.fn<() => void>();
  readonly seekSpy = vi.fn<(time: number) => void>();
  readonly onSpy = vi.fn<(event: string, handler: VkHandler) => void>();
  readonly offSpy = vi.fn<(event: string, handler: VkHandler) => void>();
  readonly destroySpy = vi.fn<() => void>();

  currentTime = 0;
  duration = 0;
  state = 'uninited';
  errorCode: number | string | null = null;

  constructor(iframe: FakeElement) {
    this.iframe = iframe;
  }

  play(): void {
    this.playSpy();
  }

  pause(): void {
    this.pauseSpy();
  }

  seek(time: number): void {
    this.seekSpy(time);
  }

  getCurrentTime(): number {
    return this.currentTime;
  }

  getDuration(): number {
    return this.duration;
  }

  getState(): string {
    return this.state;
  }

  getErrorCode(): number | string | null {
    return this.errorCode;
  }

  on(event: string, handler: VkHandler): void {
    this.onSpy(event, handler);
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler);
  }

  off(event: string, handler: VkHandler): void {
    this.offSpy(event, handler);
    this.handlers.get(event)?.delete(handler);
  }

  destroy(): void {
    this.destroySpy();
    this.handlers.clear();
  }

  emit(event: string, payload: VkEventPayload = {}): void {
    if (payload.state !== undefined) this.state = payload.state;
    if (payload.time !== undefined) this.currentTime = payload.time;
    if (payload.duration !== undefined) this.duration = payload.duration;
    if (payload.errorCode !== undefined) this.errorCode = payload.errorCode;

    const set = this.handlers.get(event);
    if (!set) return;
    for (const handler of [...set]) {
      handler(payload);
    }
  }

  listenerCount(): number {
    let total = 0;
    for (const set of this.handlers.values()) {
      total += set.size;
    }
    return total;
  }
}

type FakeDomEnv = {
  head: FakeElement;
  body: FakeElement;
  createdIframes: FakeElement[];
  createdScripts: FakeElement[];
  restore: () => void;
};

function installFakeDom(): FakeDomEnv {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const createdIframes: FakeElement[] = [];
  const createdScripts: FakeElement[] = [];

  const fakeDocument = {
    head,
    body,
    documentElement: body,
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      if (tag.toLowerCase() === 'iframe') createdIframes.push(el);
      if (tag.toLowerCase() === 'script') createdScripts.push(el);
      return el;
    },
    querySelector(selector: string): FakeElement | null {
      const match = /^script\[src="([^"]+)"\]$/.exec(selector);
      if (!match) return null;
      return head.children.find((el) => el.src === match[1]) ?? null;
    },
  };

  const fakeWindow: Record<string, unknown> = {};

  vi.stubGlobal('document', fakeDocument);
  vi.stubGlobal('window', fakeWindow);

  return {
    head,
    body,
    createdIframes,
    createdScripts,
    restore() {
      vi.unstubAllGlobals();
    },
  };
}

function makeVkSource(overrides: Partial<VideoSource> = {}): VideoSource {
  return {
    kind: 'vk',
    url: 'https://vkvideo.ru/video-123_456',
    embedUrl: 'https://vkvideo.ru/video_ext.php?oid=-123&id=456&hash=abc123',
    ownerId: '-123',
    videoId: '456',
    hash: 'abc123',
    originalInput: 'https://vkvideo.ru/video-123_456',
    ...overrides,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('VkPlayerAdapter', () => {
  let dom: FakeDomEnv;
  let container: FakeElement;
  let players: FakeVkPlayer[];
  let factorySpy: ReturnType<typeof vi.fn<VkApiFactory>>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T04:00:00Z'));
    dom = installFakeDom();
    container = new FakeElement('div');
    players = [];
    factorySpy = vi.fn<VkApiFactory>((iframe) => {
      const player = new FakeVkPlayer(iframe as unknown as FakeElement);
      players.push(player);
      return player;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    dom.restore();
  });

  function createAdapter(options: Partial<ConstructorParameters<typeof VkPlayerAdapter>[1]> = {}) {
    return new VkPlayerAdapter(container as unknown as HTMLElement, {
      loadApi: async () => factorySpy,
      ...options,
    });
  }

  async function loadAndInit(
    adapter: VkPlayerAdapter,
    source: VideoSource = makeVkSource(),
    initPayload: VkEventPayload = { state: 'unstarted', time: 0, duration: 120 },
  ): Promise<FakeVkPlayer> {
    const loadPromise = adapter.load(source);
    const iframe = dom.createdIframes[dom.createdIframes.length - 1]!;
    iframe.dispatchEvent(new Event('load'));
    await flushMicrotasks();
    const player = players[players.length - 1]!;
    player.emit('inited', initPayload);
    await loadPromise;
    return player;
  }

  it('sets js_api=1 from the first load, preserves hash, sets required iframe attributes, and waits for iframe load before creating VK.VideoPlayer', async () => {
    const adapter = createAdapter();
    const source = makeVkSource({
      embedUrl: 'https://vkvideo.ru/video_ext.php?oid=-42&id=99&hash=keep_me',
      hash: undefined,
      startSec: 37.8,
    });

    const loadPromise = adapter.load(source);
    await flushMicrotasks();

    expect(dom.createdIframes).toHaveLength(1);
    const iframe = dom.createdIframes[0]!;
    const srcUrl = new URL(iframe.src);

    expect(srcUrl.searchParams.get('oid')).toBe('-42');
    expect(srcUrl.searchParams.get('id')).toBe('99');
    expect(srcUrl.searchParams.get('js_api')).toBe('1');
    expect(srcUrl.searchParams.get('hash')).toBe('keep_me');
    expect(srcUrl.searchParams.get('t')).toBe('37');

    expect(iframe.getAttribute('allow')).toBe(
      'autoplay; encrypted-media; fullscreen; picture-in-picture; screen-wake-lock',
    );
    expect(iframe.getAttribute('allowfullscreen')).toBe('');
    expect(iframe.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');

    // loadApi already resolved, but VK.VideoPlayer must NOT run before iframe load.
    expect(factorySpy).not.toHaveBeenCalled();

    iframe.dispatchEvent(new Event('load'));
    await flushMicrotasks();

    expect(factorySpy).toHaveBeenCalledTimes(1);
    expect(factorySpy).toHaveBeenCalledWith(iframe);

    const readySpy = vi.fn();
    adapter.on('ready', readySpy);

    players[0]!.emit('inited', { state: 'unstarted', time: 37, duration: 240, videoId: '-42_99' });
    await loadPromise;

    expect(readySpy).toHaveBeenCalledTimes(1);
    expect(adapter.getTime()).toBe(37);
    expect(adapter.getDuration()).toBe(240);

    adapter.destroy();
  });

  it('adds js_api=1 and hash from source metadata when embedUrl is omitted', async () => {
    const adapter = createAdapter();
    await loadAndInit(
      adapter,
      makeVkSource({
        embedUrl: undefined,
        ownerId: '-777',
        videoId: '888',
        hash: 'from_source',
      }),
    );

    const srcUrl = new URL(dom.createdIframes[0]!.src);
    expect(srcUrl.origin + srcUrl.pathname).toBe('https://vkvideo.ru/video_ext.php');
    expect(srcUrl.searchParams.get('oid')).toBe('-777');
    expect(srcUrl.searchParams.get('id')).toBe('888');
    expect(srcUrl.searchParams.get('js_api')).toBe('1');
    expect(srcUrl.searchParams.get('hash')).toBe('from_source');

    adapter.destroy();
  });

  it('destroys previous VK.VideoPlayer and creates a brand-new iframe on source switch', async () => {
    const adapter = createAdapter();
    const firstPlayer = await loadAndInit(adapter, makeVkSource({ videoId: '111' }));
    const firstIframe = dom.createdIframes[0]!;

    expect(container.children).toEqual([firstIframe]);

    const secondPlayer = await loadAndInit(
      adapter,
      makeVkSource({
        embedUrl: 'https://vk.com/video_ext.php?oid=-123&id=222&hash=second',
        videoId: '222',
        hash: 'second',
      }),
      { state: 'unstarted', time: 0, duration: 300 },
    );
    const secondIframe = dom.createdIframes[1]!;

    expect(firstPlayer.offSpy).toHaveBeenCalled();
    expect(firstPlayer.destroySpy).toHaveBeenCalledTimes(1);
    expect(secondIframe).not.toBe(firstIframe);
    expect(container.children).toEqual([secondIframe]);
    expect(secondPlayer).not.toBe(firstPlayer);
    expect(adapter.getDuration()).toBe(300);

    // Events from stale player must be ignored.
    const playSpy = vi.fn();
    adapter.on('play', playSpy);
    firstPlayer.emit('started', { state: 'playing', time: 10, duration: 120 });
    expect(playSpy).not.toHaveBeenCalled();

    adapter.destroy();
  });

  it('handles started, resumed, paused, ended, and play() resolution semantics', async () => {
    const adapter = createAdapter();
    const player = await loadAndInit(adapter);

    const events: string[] = [];
    adapter.on('play', () => events.push('play'));
    adapter.on('pause', () => events.push('pause'));
    adapter.on('ended', () => events.push('ended'));

    const p1 = adapter.play();
    expect(player.playSpy).toHaveBeenCalledTimes(1);
    player.emit('started', { state: 'playing', time: 1, duration: 120 });
    await expect(p1).resolves.toBeUndefined();
    expect(events).toEqual(['play']);
    expect(adapter.getTime()).toBe(1);

    // Already playing -> resolves immediately without calling player.play() again.
    await expect(adapter.play()).resolves.toBeUndefined();
    expect(player.playSpy).toHaveBeenCalledTimes(1);

    player.emit('paused', { state: 'paused', time: 15, duration: 120 });
    expect(events).toEqual(['play', 'pause']);
    expect(adapter.getTime()).toBe(15);

    const p2 = adapter.play();
    expect(player.playSpy).toHaveBeenCalledTimes(2);
    player.emit('resumed', { state: 'playing', time: 15.5, duration: 120 });
    await expect(p2).resolves.toBeUndefined();
    expect(events).toEqual(['play', 'pause', 'play']);
    expect(adapter.getTime()).toBe(15.5);

    player.emit('ended', { state: 'ended', time: 120, duration: 120 });
    expect(events).toEqual(['play', 'pause', 'play', 'ended']);
    expect(adapter.getPlaybackState().paused).toBe(true);

    adapter.destroy();
  });

  it('clamps seek(sec), tracks seeking flag until seeked event, and skips upper clamp when duration <= 0.2', async () => {
    const adapter = createAdapter();
    const player = await loadAndInit(adapter, makeVkSource(), {
      state: 'paused',
      time: 10,
      duration: 100,
    });

    const seeks: number[] = [];
    adapter.on('seek', (t) => seeks.push(t));

    adapter.seek(150);
    expect(player.seekSpy).toHaveBeenLastCalledWith(99.9);
    expect(adapter.getPlaybackState().seeking).toBe(true);

    player.emit('seeked', { state: 'paused', time: 99.9, duration: 100 });
    expect(adapter.getPlaybackState().seeking).toBe(false);
    expect(seeks).toEqual([99.9]);
    expect(adapter.getTime()).toBe(99.9);

    adapter.seek(-5);
    expect(player.seekSpy).toHaveBeenLastCalledWith(0);
    expect(adapter.getPlaybackState().seeking).toBe(true);

    player.emit('seeked', { state: 'paused', time: 0, duration: 0.2 });
    expect(adapter.getPlaybackState().seeking).toBe(false);

    adapter.seek(12);
    expect(player.seekSpy).toHaveBeenLastCalledWith(12);

    adapter.destroy();
  });

  it('rejects pending play() with NotAllowedError on autoplaySoundProhibited and on 3.5s timeout', async () => {
    const adapter = createAdapter();
    const player = await loadAndInit(adapter);

    const p1 = adapter.play();
    player.emit('autoplaySoundProhibited', { state: 'paused', time: 0, duration: 120 });
    await expect(p1).rejects.toMatchObject({ name: 'NotAllowedError' });

    const p2 = adapter.play();
    const expectation = expect(p2).rejects.toMatchObject({ name: 'NotAllowedError' });
    await vi.advanceTimersByTimeAsync(3_500);
    await expectation;

    adapter.destroy();
  });

  it('aborts pending play() with AbortError on pause(), load(), and destroy()', async () => {
    const adapter = createAdapter();
    await loadAndInit(adapter);

    const pPause = adapter.play();
    adapter.pause();
    await expect(pPause).rejects.toMatchObject({ name: 'AbortError' });
    expect(players[0]!.pauseSpy).toHaveBeenCalledTimes(1);

    const pLoad = adapter.play();
    const secondLoadPromise = adapter.load(makeVkSource({ videoId: '999' }));
    await expect(pLoad).rejects.toMatchObject({ name: 'AbortError' });

    const iframe2 = dom.createdIframes[1]!;
    iframe2.dispatchEvent(new Event('load'));
    await flushMicrotasks();
    players[1]!.emit('inited', { state: 'unstarted', time: 0, duration: 60 });
    await secondLoadPromise;

    const pDestroy = adapter.play();
    adapter.destroy();
    await expect(pDestroy).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('emits ad events, triggers buffering watchdog during playing stalls, suppresses it during ads, and clears on specified events', async () => {
    const adapter = createAdapter();
    const player = await loadAndInit(adapter);

    const bufferingEvents: boolean[] = [];
    const adEvents: boolean[] = [];
    adapter.on('buffering', (b) => bufferingEvents.push(b));
    adapter.on('ad', (a) => adEvents.push(a));

    player.emit('started', { state: 'playing', time: 0, duration: 120 });

    // No stall yet at 2000ms boundary; triggers on next 500ms tick (> 2000ms).
    await vi.advanceTimersByTimeAsync(2_000);
    expect(bufferingEvents).toEqual([]);

    await vi.advanceTimersByTimeAsync(500);
    expect(bufferingEvents).toEqual([true]);
    expect(adapter.getPlaybackState().readyState).toBe(2);

    // Must not duplicate buffering: true on subsequent ticks.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bufferingEvents).toEqual([true]);

    // Clear on timeupdate.
    player.emit('timeupdate', { state: 'playing', time: 2, duration: 120 });
    expect(bufferingEvents).toEqual([true, false]);
    expect(adapter.getPlaybackState().readyState).toBe(4);

    // Trigger and clear on each remaining clearing event.
    const clearEvents = ['started', 'resumed', 'paused', 'ended', 'adStarted'] as const;
    for (const evt of clearEvents) {
      if (evt !== 'started') {
        player.emit('started', { state: 'playing', time: 5, duration: 120 });
      }
      await vi.advanceTimersByTimeAsync(2_500);
      expect(bufferingEvents[bufferingEvents.length - 1]).toBe(true);

      player.emit(evt, { time: 6, duration: 120 });
      expect(bufferingEvents[bufferingEvents.length - 1]).toBe(false);
    }

    // Watchdog must remain suppressed while inAd is true.
    expect(adEvents).toEqual([true]);
    player.emit('started', { state: 'playing', time: 6, duration: 120 });
    const countBeforeAdWait = bufferingEvents.length;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(bufferingEvents).toHaveLength(countBeforeAdWait);

    // Ending ad resets stall timer so playback doesn't immediately flag buffering.
    player.emit('adCompleted', { state: 'playing', time: 6, duration: 120 });
    expect(adEvents).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(bufferingEvents).toHaveLength(countBeforeAdWait);

    // Resumes detecting stall after ad completes.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bufferingEvents[bufferingEvents.length - 1]).toBe(true);

    adapter.destroy();
  });

  it('emits VK_INIT_TIMEOUT with clear Russian message mentioning hash/embed restrictions after 12s', async () => {
    const adapter = createAdapter();
    const errors: PlayerError[] = [];
    adapter.on('error', (err) => errors.push(err));

    const loadPromise = adapter.load(makeVkSource());
    const expectation = expect(loadPromise).rejects.toThrow(/VK Видео не ответило/);

    dom.createdIframes[0]!.dispatchEvent(new Event('load'));
    await flushMicrotasks();

    await vi.advanceTimersByTimeAsync(12_000);
    await expectation;

    expect(errors).toHaveLength(1);
    expect(errors[0]!.code).toBe('VK_INIT_TIMEOUT');
    expect(errors[0]!.message).toContain('hash');
    expect(errors[0]!.message).toContain('встраивание');
    expect(adapter.getPlaybackState()).toEqual<PlayerPlaybackState>({
      paused: true,
      readyState: 0,
      playbackRate: 1,
      seeking: false,
    });

    adapter.destroy();
  });

  it('emits VK_<errorCode> with Russian message on error event and rejects pending load/play', async () => {
    const adapter = createAdapter();
    const errors: PlayerError[] = [];
    adapter.on('error', (err) => errors.push(err));

    const loadPromise = adapter.load(makeVkSource());
    const loadExpectation = expect(loadPromise).rejects.toThrow(/код 42/);
    dom.createdIframes[0]!.dispatchEvent(new Event('load'));
    await flushMicrotasks();

    players[0]!.emit('error', { state: 'error', errorCode: 42 });
    await loadExpectation;

    expect(errors[0]!.code).toBe('VK_42');
    expect(errors[0]!.message).toContain('VK Видео');

    const player2 = await loadAndInit(adapter, makeVkSource({ videoId: '555' }));
    const playPromise = adapter.play();
    const playExpectation = expect(playPromise).rejects.toMatchObject({
      name: 'AbortError',
      message: expect.stringMatching(/VK Видео/),
    });
    player2.emit('error', { state: 'error', errorCode: null });
    await playExpectation;

    expect(errors[1]!.code).toBe('VK_UNKNOWN');

    await expect(adapter.play()).rejects.toMatchObject({
      name: 'AbortError',
      message: expect.stringMatching(/VK Видео/),
    });
    adapter.destroy();
  });

  it('reports getPlaybackState() accurately across lifecycle states', async () => {
    const adapter = createAdapter();
    expect(adapter.getPlaybackState()).toEqual({
      paused: true,
      readyState: 0,
      playbackRate: 1,
      seeking: false,
    });

    const player = await loadAndInit(adapter, makeVkSource(), {
      state: 'unstarted',
      time: 0,
      duration: 90,
    });
    expect(adapter.getPlaybackState()).toEqual({
      paused: true,
      readyState: 1,
      playbackRate: 1,
      seeking: false,
    });

    player.emit('started', { state: 'playing', time: 2, duration: 90 });
    expect(adapter.getPlaybackState()).toEqual({
      paused: false,
      readyState: 4,
      playbackRate: 1,
      seeking: false,
    });

    adapter.seek(20);
    expect(adapter.getPlaybackState().seeking).toBe(true);
    expect(adapter.getPlaybackState().playbackRate).toBe(1);

    player.emit('seeked', { state: 'playing', time: 20, duration: 90 });
    expect(adapter.getPlaybackState().seeking).toBe(false);

    player.emit('paused', { state: 'paused', time: 20, duration: 90 });
    expect(adapter.getPlaybackState()).toEqual({
      paused: true,
      readyState: 4,
      playbackRate: 1,
      seeking: false,
    });

    adapter.destroy();
  });

  it('cleans up watchdog, timers, listeners, player, and iframe on destroy()', async () => {
    const adapter = createAdapter();
    const player = await loadAndInit(adapter);
    const iframe = dom.createdIframes[0]!;

    const bufferingSpy = vi.fn();
    const playSpy = vi.fn();
    adapter.on('buffering', bufferingSpy);
    adapter.on('play', playSpy);

    player.emit('started', { state: 'playing', time: 0, duration: 120 });
    expect(playSpy).toHaveBeenCalledTimes(1);

    adapter.destroy();

    expect(player.offSpy).toHaveBeenCalledTimes(11);
    expect(player.destroySpy).toHaveBeenCalledTimes(1);
    expect(player.listenerCount()).toBe(0);
    expect(container.children).toHaveLength(0);
    expect(iframe.parentNode).toBeNull();

    // Watchdog must not fire after destroy.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(bufferingSpy).not.toHaveBeenCalled();

    // Further loads are ignored after destroy.
    await adapter.load(makeVkSource());
    expect(dom.createdIframes).toHaveLength(1);
  });

  it('emits VK_INVALID_SOURCE when source lacks embedUrl and oid/id', async () => {
    const adapter = createAdapter();
    const errors: PlayerError[] = [];
    adapter.on('error', (err) => errors.push(err));

    await expect(
      adapter.load({
        kind: 'vk',
        url: 'https://vkvideo.ru/',
        originalInput: 'https://vkvideo.ru/',
      }),
    ).rejects.toThrow();

    expect(errors).toHaveLength(1);
    expect(errors[0]!.code).toBe('VK_INVALID_SOURCE');
    adapter.destroy();
  });

  it('reports ordered VK loading stages, errors, timeouts, iframe_error, and raw postMessage spy via onDebug', async () => {
    const debugEvents: Array<{ adapter: string; stage: string; details?: Record<string, unknown> }> = [];
    const onDebug = (evt: { adapter: string; stage: string; details?: Record<string, unknown> }) => {
      debugEvents.push(evt);
    };

    const windowListeners = new Set<(event: MessageEvent) => void>();
    const addSpy = vi.fn((type: string, cb: (event: MessageEvent) => void) => {
      if (type === 'message') windowListeners.add(cb);
    });
    const removeSpy = vi.fn((type: string, cb: (event: MessageEvent) => void) => {
      if (type === 'message') windowListeners.delete(cb);
    });
    Object.assign(window, {
      addEventListener: addSpy,
      removeEventListener: removeSpy,
      location: { origin: 'http://192.168.1.10:5173' },
      isSecureContext: false,
    });

    const adapter = createAdapter({ onDebug } as never);
    const loadPromise = adapter.load(makeVkSource());
    const iframe = dom.createdIframes[0]!;
    await flushMicrotasks();

    // Dispatch raw postMessage events from VK origin (non-timeupdate logged, timeupdate skipped).
    for (const cb of [...windowListeners]) {
      cb({ origin: 'https://vkvideo.ru', source: null, data: { event: 'timeupdate', time: 1 } } as MessageEvent);
      cb({ origin: 'https://vkvideo.ru', source: null, data: { event: 'customReady', ok: true } } as MessageEvent);
    }

    iframe.dispatchEvent(new Event('load'));
    await flushMicrotasks();
    players[0]!.emit('inited', { state: 'unstarted', time: 0, duration: 120 });
    await loadPromise;

    const stages = debugEvents.map((e) => e.stage);
    for (const expectedStage of [
      'load_start',
      'embed_url_built',
      'iframe_mounted',
      'api_load_start',
      'api_loaded',
      'iframe_load',
      'player_creating',
      'player_created',
      'event_inited',
      'raw_message',
    ]) {
      expect(stages, `expected stage ${expectedStage}`).toContain(expectedStage);
    }
    expect(debugEvents.filter((e) => e.stage === 'raw_message')).toHaveLength(1);

    // Invalid source logs embed_url_error.
    await expect(
      adapter.load({ kind: 'vk', url: 'https://vkvideo.ru/', originalInput: 'https://vkvideo.ru/' }),
    ).rejects.toThrow();
    expect(debugEvents.map((e) => e.stage)).toContain('embed_url_error');

    // iframe error event rejects load() with VK_IFRAME_ERROR and logs iframe_error.
    const errors: PlayerError[] = [];
    adapter.on('error', (err) => errors.push(err));
    const iframeErrLoad = adapter.load(makeVkSource({ videoId: '777' }));
    const iframeErrExpect = expect(iframeErrLoad).rejects.toThrow(/VK Видео/);
    dom.createdIframes[dom.createdIframes.length - 1]!.dispatchEvent(new Event('error'));
    await iframeErrExpect;
    expect(errors.at(-1)?.code).toBe('VK_IFRAME_ERROR');
    expect(debugEvents.map((e) => e.stage)).toContain('iframe_error');

    // Init timeout logs init_timeout.
    const timeoutLoad = adapter.load(makeVkSource({ videoId: '888' }));
    const timeoutExpect = expect(timeoutLoad).rejects.toThrow(/VK Видео не ответило/);
    dom.createdIframes[dom.createdIframes.length - 1]!.dispatchEvent(new Event('load'));
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(12_000);
    await timeoutExpect;
    expect(debugEvents.map((e) => e.stage)).toContain('init_timeout');

    // Play timeout logs play_timeout, autoplaySoundProhibited logs event_autoplay_blocked, error logs event_error.
    const p = await loadAndInit(adapter, makeVkSource({ videoId: '999' }));
    const playTimeout = adapter.play();
    const playTimeoutExpect = expect(playTimeout).rejects.toMatchObject({ name: 'NotAllowedError' });
    await vi.advanceTimersByTimeAsync(3_500);
    await playTimeoutExpect;
    expect(debugEvents.map((e) => e.stage)).toContain('play_timeout');

    const playBlocked = adapter.play();
    p.emit('autoplaySoundProhibited', { state: 'paused' });
    await expect(playBlocked).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(debugEvents.map((e) => e.stage)).toContain('event_autoplay_blocked');

    p.emit('error', { state: 'error', errorCode: 15 });
    expect(debugEvents.map((e) => e.stage)).toContain('event_error');

    // Spy message listener must be removed on destroy().
    adapter.destroy();
    expect(removeSpy).toHaveBeenCalledWith('message', expect.any(Function));
    expect(windowListeners.size).toBe(0);
  });

  it('logs api_load_error and player_init_error via onDebug when loader or factory throws', async () => {
    const debugEvents: Array<{ adapter: string; stage: string; details?: Record<string, unknown> }> = [];
    const onDebug = (evt: { adapter: string; stage: string; details?: Record<string, unknown> }) => {
      debugEvents.push(evt);
    };

    const failApiAdapter = new VkPlayerAdapter(container as unknown as HTMLElement, {
      loadApi: () => Promise.reject(new Error('network down')),
      onDebug,
    } as never);
    const p1 = failApiAdapter.load(makeVkSource());
    const p1Expect = expect(p1).rejects.toThrow(/network down/);
    dom.createdIframes[0]!.dispatchEvent(new Event('load'));
    await p1Expect;
    expect(debugEvents.map((e) => e.stage)).toContain('api_load_error');
    failApiAdapter.destroy();

    const failInitAdapter = new VkPlayerAdapter(container as unknown as HTMLElement, {
      loadApi: async () => () => {
        throw new Error('boom');
      },
      onDebug,
    } as never);
    const p2 = failInitAdapter.load(makeVkSource());
    const p2Expect = expect(p2).rejects.toThrow(/boom/);
    dom.createdIframes[1]!.dispatchEvent(new Event('load'));
    await p2Expect;
    expect(debugEvents.map((e) => e.stage)).toContain('player_init_error');
    failInitAdapter.destroy();
  });

  it('suppresses startup, duplicate, ended, and pending-play paused events and emits pause only after started/resumed', async () => {
    const adapter = createAdapter();
    const pauses: number[] = [];
    const plays: number[] = [];
    adapter.on('pause', () => pauses.push(1));
    adapter.on('play', () => plays.push(1));

    const player = await loadAndInit(adapter, makeVkSource(), {
      state: 'unstarted',
      time: 0,
      duration: 120,
    });

    // inited ('unstarted') -> paused must not emit pause.
    player.emit('paused', { state: 'paused', time: 0, duration: 120 });
    expect(pauses).toEqual([]);

    // paused while play() is pending (e.g. mobile autoplay block) must not emit pause.
    const playPromise = adapter.play();
    player.emit('paused', { state: 'paused', time: 0, duration: 120 });
    expect(pauses).toEqual([]);

    player.emit('started', { state: 'playing', time: 1, duration: 120 });
    await expect(playPromise).resolves.toBeUndefined();
    expect(plays).toEqual([1]);

    // playing -> paused emits pause; duplicate paused does not.
    player.emit('paused', { state: 'paused', time: 10, duration: 120 });
    player.emit('paused', { state: 'paused', time: 10, duration: 120 });
    expect(pauses).toEqual([1]);

    // resumed -> paused emits pause.
    player.emit('resumed', { state: 'playing', time: 11, duration: 120 });
    player.emit('paused', { state: 'paused', time: 15, duration: 120 });
    expect(pauses).toEqual([1, 1]);

    // ended -> paused must not emit pause.
    player.emit('ended', { state: 'ended', time: 120, duration: 120 });
    player.emit('paused', { state: 'paused', time: 120, duration: 120 });
    expect(pauses).toEqual([1, 1]);

    adapter.destroy();
  });
});

describe('VkPlayerAdapter default lazy singleton script loader', () => {
  let dom: FakeDomEnv;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    dom = installFakeDom();
  });

  afterEach(() => {
    vi.useRealTimers();
    dom.restore();
  });

  it('injects videoplayer.js once, times out after 15s, removes failed script, and retries cleanly', async () => {
    const { VkPlayerAdapter: FreshAdapter } = await import('./vkAdapter');
    const container = new FakeElement('div');
    const adapter = new FreshAdapter(container as unknown as HTMLElement);
    const errors: PlayerError[] = [];
    adapter.on('error', (err) => errors.push(err));

    const firstLoad = adapter.load(makeVkSource());
    const firstExpectation = expect(firstLoad).rejects.toThrow(/15 с/);
    dom.createdIframes[0]!.dispatchEvent(new Event('load'));

    expect(dom.createdScripts).toHaveLength(1);
    expect(dom.createdScripts[0]!.src).toBe('https://vkvideo.ru/js/api/videoplayer.js');
    expect(dom.createdScripts[0]!.async).toBe(true);

    await vi.advanceTimersByTimeAsync(15_000);
    await firstExpectation;

    expect(errors[0]!.code).toBe('VK_API_LOAD_ERROR');
    expect(dom.head.children).toHaveLength(0);

    // Retry succeeds and reuses singleton across a second load.
    const secondLoad = adapter.load(makeVkSource({ videoId: '2' }));
    dom.createdIframes[1]!.dispatchEvent(new Event('load'));
    expect(dom.createdScripts).toHaveLength(2);

    const createdPlayers: FakeVkPlayer[] = [];
    (window as unknown as { VK: { VideoPlayer: VkApiFactory } }).VK = {
      VideoPlayer(iframe) {
        const p = new FakeVkPlayer(iframe as unknown as FakeElement);
        createdPlayers.push(p);
        return p;
      },
    };
    dom.createdScripts[1]!.dispatchEvent(new Event('load'));
    await flushMicrotasks();
    createdPlayers[0]!.emit('inited', { state: 'unstarted', time: 0, duration: 50 });
    await secondLoad;

    const thirdLoad = adapter.load(makeVkSource({ videoId: '3' }));
    dom.createdIframes[2]!.dispatchEvent(new Event('load'));
    await flushMicrotasks();
    expect(dom.createdScripts).toHaveLength(2);
    createdPlayers[1]!.emit('inited', { state: 'unstarted', time: 0, duration: 50 });
    await thirdLoad;

    adapter.destroy();
  });
});
