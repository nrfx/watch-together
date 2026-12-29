import type { VideoSource } from '@watch-together/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mapYouTubeError,
  YouTubePlayerAdapter,
  type YouTubeNamespaceLike,
  type YouTubePlayerLike,
} from './youtubeAdapter';

type PlayerEvents = NonNullable<
  ConstructorParameters<YouTubeNamespaceLike['Player']>[1]['events']
>;
type PlayerOptions = ConstructorParameters<YouTubeNamespaceLike['Player']>[1];

class FakeElement {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  src = '';
  async = false;
  onerror: (() => void) | null = null;

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  querySelector(selector: string): FakeElement | null {
    if (selector === 'iframe') {
      return this.children.find((child) => child.tagName === 'iframe') ?? null;
    }
    const srcMatch = /^script\[src="([^"]+)"\]$/.exec(selector);
    if (srcMatch) {
      return (
        this.children.find(
          (child) => child.tagName === 'script' && child.src === srcMatch[1],
        ) ?? null
      );
    }
    return null;
  }
}

class FakeYTPlayer implements YouTubePlayerLike {
  readonly options: PlayerOptions;
  readonly events: PlayerEvents;
  readonly iframe: FakeElement;
  readonly playVideo = vi.fn<() => void>();
  readonly pauseVideo = vi.fn<() => void>();
  readonly seekTo = vi.fn<(seconds: number, allowSeekAhead?: boolean) => void>();
  readonly destroy = vi.fn<() => void>();

  currentTime = 0;
  duration = 600;
  playerState = -1;
  exposeIframeOnConstruct: boolean;

  constructor(
    _slot: FakeElement,
    options: PlayerOptions,
    exposeIframeOnConstruct = true,
  ) {
    this.options = options;
    this.events = options.events ?? {};
    this.iframe = new FakeElement('iframe');
    this.exposeIframeOnConstruct = exposeIframeOnConstruct;
  }

  getCurrentTime(): number {
    return this.currentTime;
  }

  getDuration(): number {
    return this.duration;
  }

  getPlayerState(): number {
    return this.playerState;
  }

  getIframe(): HTMLIFrameElement | null {
    if (!this.exposeIframeOnConstruct) return null;
    return this.iframe as unknown as HTMLIFrameElement;
  }

  emitReady(): void {
    this.exposeIframeOnConstruct = true;
    this.events.onReady?.({ target: this });
  }

  emitState(state: number): void {
    this.playerState = state;
    this.events.onStateChange?.({ data: state, target: this });
  }

  emitError(code: number): void {
    this.events.onError?.({ data: code, target: this });
  }

  emitAutoplayBlocked(): void {
    this.events.onAutoplayBlocked?.({ target: this });
  }
}

function makeSource(overrides: Partial<VideoSource> = {}): VideoSource {
  return {
    kind: 'youtube',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    videoId: 'dQw4w9WgXcQ',
    originalInput: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    ...overrides,
  };
}

function setupHarness(options: {
  exposeIframeOnConstruct?: boolean;
  origin?: string;
} = {}) {
  const container = new FakeElement('div');
  const players: FakeYTPlayer[] = [];
  const slots: FakeElement[] = [];

  const YT: YouTubeNamespaceLike = {
    Player: class {
      constructor(slot: HTMLElement | string, playerOptions: PlayerOptions) {
        const instance = new FakeYTPlayer(
          slot as unknown as FakeElement,
          playerOptions,
          options.exposeIframeOnConstruct ?? true,
        );
        players.push(instance);
        return instance as unknown as YouTubePlayerLike;
      }
    } as unknown as YouTubeNamespaceLike['Player'],
  };

  const adapter = new YouTubePlayerAdapter(container as unknown as HTMLElement, {
    loadApi: () => Promise.resolve(YT),
    createElement: (tag) => {
      const el = new FakeElement(tag);
      slots.push(el);
      return el as unknown as HTMLElement;
    },
    origin: options.origin ?? 'https://watch.example',
  });

  async function loadAndReady(
    source: VideoSource = makeSource(),
    configure?: (player: FakeYTPlayer) => void,
  ): Promise<FakeYTPlayer> {
    const loadPromise = adapter.load(source);
    await Promise.resolve();
    const player = players[players.length - 1];
    if (!player) throw new Error('FakeYTPlayer was not constructed');
    configure?.(player);
    player.emitReady();
    await loadPromise;
    return player;
  }

  return { adapter, container, players, slots, loadAndReady };
}

describe('YouTubePlayerAdapter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('loads player with required playerVars and sets iframe referrerpolicy and allow on construct and onReady', async () => {
    const { adapter, players } = setupHarness({
      exposeIframeOnConstruct: false,
      origin: 'https://watch.example',
    });

    const readySpy = vi.fn();
    adapter.on('ready', readySpy);

    const loadPromise = adapter.load(makeSource({ startSec: 42.9 }));
    await Promise.resolve();
    const player = players[0]!;

    expect(player.options).toMatchObject({
      width: '100%',
      height: '100%',
      videoId: 'dQw4w9WgXcQ',
      playerVars: {
        playsinline: 1,
        enablejsapi: 1,
        origin: 'https://watch.example',
        rel: 0,
        iv_load_policy: 3,
        controls: 1,
        fs: 0,
        autoplay: 0,
        start: 42,
      },
    });
    expect(player.iframe.getAttribute('referrerpolicy')).toBeNull();

    // Now simulate iframe appearing in onReady.
    player.emitReady();
    await loadPromise;

    expect(readySpy).toHaveBeenCalledTimes(1);
    expect(player.iframe.getAttribute('referrerpolicy')).toBe(
      'strict-origin-when-cross-origin',
    );
    expect(player.iframe.getAttribute('allow')).toBe(
      'autoplay; encrypted-media; picture-in-picture',
    );

    // Also verify immediate attribute application right after construction.
    const h2 = setupHarness({ exposeIframeOnConstruct: true });
    const p2Promise = h2.adapter.load(makeSource());
    await Promise.resolve();
    const p2 = h2.players[0]!;
    expect(p2.options.playerVars?.start).toBeUndefined();
    expect(p2.iframe.getAttribute('referrerpolicy')).toBe(
      'strict-origin-when-cross-origin',
    );
    expect(p2.iframe.getAttribute('allow')).toBe(
      'autoplay; encrypted-media; picture-in-picture',
    );
    p2.emitReady();
    await p2Promise;

    adapter.destroy();
    h2.adapter.destroy();
  });

  it('uses lazy singleton DOM loader with deduplication, 15s timeout, and retry after timeout', async () => {
    const head = new FakeElement('head');
    const fakeDoc = {
      head,
      documentElement: head,
      createElement: (tag: string) => new FakeElement(tag),
      querySelector: (selector: string) => head.querySelector(selector),
    };
    const fakeWin: {
      location: { origin: string };
      YT?: YouTubeNamespaceLike;
      onYouTubeIframeAPIReady?: () => void;
    } = {
      location: { origin: 'https://watch.example' },
    };

    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal('window', fakeWin);

    const c1 = new FakeElement('div');
    const c2 = new FakeElement('div');
    const a1 = new YouTubePlayerAdapter(c1 as unknown as HTMLElement);
    const a2 = new YouTubePlayerAdapter(c2 as unknown as HTMLElement);

    const p1 = a1.load(makeSource());
    const p2 = a2.load(makeSource({ videoId: '9bZkp7q19f0' }));

    // Only one script tag should be injected for concurrent loads.
    expect(head.children).toHaveLength(1);
    expect(head.children[0]!.src).toBe('https://www.youtube.com/iframe_api');

    const p1Rejected = expect(p1).rejects.toThrow(/время ожидания/i);
    const p2Rejected = expect(p2).rejects.toThrow(/время ожидания/i);
    await vi.advanceTimersByTimeAsync(15_000);
    await p1Rejected;
    await p2Rejected;
    expect(head.children).toHaveLength(0);

    // Retry after timeout should insert a new script and succeed once ready callback fires.
    const players: FakeYTPlayer[] = [];
    const p3 = a1.load(makeSource());
    expect(head.children).toHaveLength(1);
    fakeWin.YT = {
      Player: class {
        constructor(slot: HTMLElement | string, opts: PlayerOptions) {
          const instance = new FakeYTPlayer(slot as unknown as FakeElement, opts);
          players.push(instance);
          return instance as unknown as YouTubePlayerLike;
        }
      } as unknown as YouTubeNamespaceLike['Player'],
    };
    fakeWin.onYouTubeIframeAPIReady?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(players).toHaveLength(1);
    players[0]!.emitReady();
    await p3;

    a1.destroy();
    a2.destroy();
  });

  it('destroys and recreates YT.Player cleanly on second load while preserving listeners', async () => {
    const { adapter, players, slots, container, loadAndReady } = setupHarness();
    const readySpy = vi.fn();
    adapter.on('ready', readySpy);

    const first = await loadAndReady(makeSource({ videoId: 'aaaaaaaaaaa' }));
    const pendingPlay = adapter.play();
    const abortedExpectation = expect(pendingPlay).rejects.toMatchObject({
      name: 'AbortError',
    });

    const second = await loadAndReady(makeSource({ videoId: 'bbbbbbbbbbb' }));
    await abortedExpectation;

    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(second.destroy).not.toHaveBeenCalled();
    expect(players).toHaveLength(2);
    expect(second.options.videoId).toBe('bbbbbbbbbbb');
    expect(slots[0]!.parentNode).toBeNull();
    expect(slots[1]!.parentNode).toBe(container);
    expect(readySpy).toHaveBeenCalledTimes(2);

    adapter.destroy();
  });

  it('handles play(), immediate resolve when PLAYING, pause(), and AbortError', async () => {
    const { adapter, loadAndReady } = setupHarness();
    const player = await loadAndReady();

    const playEvents: number[] = [];
    const pauseEvents: number[] = [];
    adapter.on('play', () => playEvents.push(1));
    adapter.on('pause', () => pauseEvents.push(1));

    const playPromise = adapter.play();
    expect(player.playVideo).toHaveBeenCalledTimes(1);
    player.emitState(1);
    await expect(playPromise).resolves.toBeUndefined();
    expect(playEvents).toHaveLength(1);

    // Resolving immediately when already PLAYING.
    await expect(adapter.play()).resolves.toBeUndefined();
    expect(player.playVideo).toHaveBeenCalledTimes(1);

    adapter.pause();
    expect(player.pauseVideo).toHaveBeenCalledTimes(1);
    player.emitState(2);
    expect(pauseEvents).toHaveLength(1);

    // Calling pause() while play() is pending rejects with AbortError.
    const pendingPlay = adapter.play();
    const abortCheck = expect(pendingPlay).rejects.toMatchObject({
      name: 'AbortError',
    });
    adapter.pause();
    await abortCheck;
    expect(player.pauseVideo).toHaveBeenCalledTimes(2);

    adapter.destroy();
  });

  it('rejects play() with NotAllowedError on onAutoplayBlocked and on 3.5s timeout', async () => {
    const { adapter, loadAndReady } = setupHarness();
    const player = await loadAndReady();

    const blockedPlay = adapter.play();
    const blockedCheck = expect(blockedPlay).rejects.toMatchObject({
      name: 'NotAllowedError',
    });
    player.emitAutoplayBlocked();
    await blockedCheck;

    const timedOutPlay = adapter.play();
    const timeoutCheck = expect(timedOutPlay).rejects.toMatchObject({
      name: 'NotAllowedError',
    });
    await vi.advanceTimersByTimeAsync(3_499);
    await vi.advanceTimersByTimeAsync(1);
    await timeoutCheck;

    adapter.destroy();
  });

  it('clamps seek() to [0, duration - 0.1] and detects delayed seek completion via 300ms poll', async () => {
    const { adapter, loadAndReady } = setupHarness();
    const player = await loadAndReady(makeSource(), (p) => {
      p.duration = 100;
      p.currentTime = 10;
    });

    const seeks: number[] = [];
    adapter.on('seek', (sec) => seeks.push(sec));

    adapter.seek(150);
    expect(player.seekTo).toHaveBeenLastCalledWith(99.9, true);
    expect(adapter.getPlaybackState().seeking).toBe(true);

    adapter.seek(-5);
    expect(player.seekTo).toHaveBeenLastCalledWith(0, true);

    adapter.seek(60);
    expect(player.seekTo).toHaveBeenLastCalledWith(60, true);

    // Simulate > 1.2s lag before YouTube reports the new time (no short TTL expiry).
    await vi.advanceTimersByTimeAsync(2_400);
    expect(seeks).toEqual([]);
    expect(adapter.getPlaybackState().seeking).toBe(true);

    // Within 1.5s tolerance of target 60.
    player.currentTime = 59.1;
    await vi.advanceTimersByTimeAsync(300);
    expect(seeks).toEqual([59.1]);
    expect(adapter.getPlaybackState().seeking).toBe(false);

    // Does not clamp when duration <= 0.2.
    player.duration = 0.2;
    adapter.seek(5);
    expect(player.seekTo).toHaveBeenLastCalledWith(5, true);

    adapter.destroy();
  });

  it('resets pending programmatic seek target when user manually seeks elsewhere and emits subsequent seeks', async () => {
    const { adapter, loadAndReady } = setupHarness();
    const player = await loadAndReady(makeSource(), (p) => {
      p.duration = 600;
      p.currentTime = 10;
    });

    const seeks: number[] = [];
    adapter.on('seek', (sec) => seeks.push(sec));

    player.emitState(1); // PLAYING
    adapter.seek(60);
    expect(adapter.getPlaybackState().seeking).toBe(true);

    // Smooth pre-seek playback ticks near expected (10 -> 10.3 -> 10.6 -> 10.9) must NOT clear seeking prematurely.
    player.currentTime = 10.3;
    await vi.advanceTimersByTimeAsync(300);
    player.currentTime = 10.6;
    await vi.advanceTimersByTimeAsync(300);
    player.currentTime = 10.9;
    await vi.advanceTimersByTimeAsync(300);
    expect(adapter.getPlaybackState().seeking).toBe(true);
    expect(seeks).toEqual([]);

    // User manually scrubs to 200 while programmatic seek(60) never completed.
    player.currentTime = 200;
    await vi.advanceTimersByTimeAsync(300);
    expect(adapter.getPlaybackState().seeking).toBe(false);
    expect(seeks).toEqual([200]);

    // Subsequent user seek to 320 must also be emitted (not ignored).
    player.currentTime = 320;
    await vi.advanceTimersByTimeAsync(300);
    expect(seeks).toEqual([200, 320]);

    adapter.destroy();
  });

  it('detects manual seeks while paused and playing without false positives during normal playback', async () => {
    const { adapter, loadAndReady } = setupHarness();
    const player = await loadAndReady(makeSource(), (p) => {
      p.currentTime = 10;
    });

    const seeks: number[] = [];
    adapter.on('seek', (sec) => seeks.push(sec));

    // Paused manual jump > 1.2s.
    player.currentTime = 11.1;
    await vi.advanceTimersByTimeAsync(300);
    expect(seeks).toEqual([]);

    player.currentTime = 25;
    await vi.advanceTimersByTimeAsync(300);
    expect(seeks).toEqual([25]);

    // Playing normally advances smoothly; no false seek.
    player.emitState(1);
    player.currentTime = 25.3;
    await vi.advanceTimersByTimeAsync(300);
    player.currentTime = 25.6;
    await vi.advanceTimersByTimeAsync(300);
    expect(seeks).toEqual([25]);

    // Playing manual jump > 1.2s above expected (25.6 + 0.3 = 25.9).
    player.currentTime = 30;
    await vi.advanceTimersByTimeAsync(300);
    expect(seeks).toEqual([25, 30]);

    adapter.destroy();
  });

  it('guards YouTube seekTo quirk when paused so PLAYING is paused immediately without emitting play', async () => {
    const { adapter, loadAndReady } = setupHarness();
    const player = await loadAndReady(makeSource(), (p) => {
      p.currentTime = 5;
      p.duration = 300;
    });

    const plays: number[] = [];
    const pauses: number[] = [];
    const seeks: number[] = [];
    adapter.on('play', () => plays.push(1));
    adapter.on('pause', () => pauses.push(1));
    adapter.on('seek', (sec) => seeks.push(sec));

    adapter.seek(120);
    player.emitState(1); // Quirk PLAYING during pending paused seek.

    expect(player.pauseVideo).toHaveBeenCalledTimes(1);
    expect(plays).toEqual([]);
    expect(adapter.getPlaybackState()).toEqual({
      paused: true,
      readyState: 4,
      playbackRate: 1,
      seeking: true,
    });

    // Bounce PAUSED event from our pauseVideo() call should not emit spurious pause.
    player.emitState(2);
    expect(pauses).toEqual([]);

    // Seek completion still emits once player catches up.
    player.currentTime = 120;
    await vi.advanceTimersByTimeAsync(300);
    expect(seeks).toEqual([120]);
    expect(adapter.getPlaybackState().seeking).toBe(false);

    adapter.destroy();
  });

  it('detects ad start and exit via duration heuristic during PLAYING and ignores short videos', async () => {
    const { adapter, loadAndReady } = setupHarness();
    const player = await loadAndReady(makeSource(), (p) => {
      p.duration = 600;
    });

    const adEvents: boolean[] = [];
    adapter.on('ad', (isAd) => adEvents.push(isAd));

    player.emitState(1);
    expect(adEvents).toEqual([]);

    // Ad begins (30s < 600 * 0.5 and <= 120).
    player.duration = 30;
    await vi.advanceTimersByTimeAsync(300);
    expect(adEvents).toEqual([true]);

    // Still in ad; no duplicate emit.
    player.duration = 25;
    await vi.advanceTimersByTimeAsync(300);
    expect(adEvents).toEqual([true]);

    // Duration restored (>= 600 * 0.8 = 480).
    player.duration = 600;
    await vi.advanceTimersByTimeAsync(300);
    expect(adEvents).toEqual([true, false]);

    // Short video (<= 60s) should never trigger ad heuristic.
    const shortPlayer = await loadAndReady(makeSource({ videoId: 'ccccccccccc' }), (p) => {
      p.duration = 45;
    });
    shortPlayer.emitState(1);
    shortPlayer.duration = 10;
    await vi.advanceTimersByTimeAsync(300);
    expect(adEvents).toEqual([true, false]);

    adapter.destroy();
  });

  it('maps YouTube error codes 2, 5, 100, 101, 150, 153 and emits YT_<code> errors', async () => {
    const expectedCodes = [2, 5, 100, 101, 150, 153];
    for (const code of expectedCodes) {
      const msg = mapYouTubeError(code);
      expect(msg.length).toBeGreaterThan(5);
      expect(msg).not.toContain(`код ${code}`);
    }
    expect(mapYouTubeError(101)).toBe(mapYouTubeError(150));
    expect(mapYouTubeError(153)).toMatch(/Referer/i);
    expect(mapYouTubeError(999)).toContain('999');

    const { adapter, players } = setupHarness();
    const errors: Array<{ code: string; message: string }> = [];
    adapter.on('error', (err) => errors.push(err));

    // Error before onReady rejects load() and emits YT_153.
    const loadPromise = adapter.load(makeSource());
    await Promise.resolve();
    const first = players[0]!;
    const loadCheck = expect(loadPromise).rejects.toThrow(/Referer/i);
    first.emitError(153);
    await loadCheck;
    expect(errors).toEqual([{ code: 'YT_153', message: mapYouTubeError(153) }]);

    // Error after onReady emits YT_<code> and aborts pending play without NotAllowedError.
    const secondPromise = adapter.load(makeSource());
    await Promise.resolve();
    const second = players[1]!;
    second.emitReady();
    await secondPromise;

    const pendingPlay = adapter.play();
    const playAbortCheck = expect(pendingPlay).rejects.toMatchObject({
      name: 'AbortError',
    });
    second.emitError(100);
    await playAbortCheck;
    expect(errors[1]).toEqual({ code: 'YT_100', message: mapYouTubeError(100) });

    // Subsequent play() after fatal error must fail immediately with AbortError (no 3.5s NotAllowedError timeout).
    await expect(adapter.play()).rejects.toMatchObject({
      name: 'AbortError',
      message: mapYouTubeError(100),
    });

    adapter.destroy();
  });

  it('reports accurate getPlaybackState() across lifecycle states', async () => {
    const { adapter, loadAndReady } = setupHarness();

    expect(adapter.getPlaybackState()).toEqual({
      paused: true,
      readyState: 0,
      playbackRate: 1,
      seeking: false,
    });

    const player = await loadAndReady();
    expect(adapter.getPlaybackState()).toEqual({
      paused: true,
      readyState: 4,
      playbackRate: 1,
      seeking: false,
    });

    player.emitState(3); // BUFFERING
    expect(adapter.getPlaybackState()).toEqual({
      paused: true,
      readyState: 2,
      playbackRate: 1,
      seeking: false,
    });

    player.emitState(1); // PLAYING
    expect(adapter.getPlaybackState()).toEqual({
      paused: false,
      readyState: 4,
      playbackRate: 1,
      seeking: false,
    });

    adapter.seek(30);
    expect(adapter.getPlaybackState()).toEqual({
      paused: false,
      readyState: 4,
      playbackRate: 1,
      seeking: true,
    });

    adapter.destroy();
  });

  it('cleans up polling, timers, pending promises, player, slot, and listeners on destroy()', async () => {
    const { adapter, slots, loadAndReady } = setupHarness();
    const player = await loadAndReady();

    const seekSpy = vi.fn();
    const errorSpy = vi.fn();
    adapter.on('seek', seekSpy);
    adapter.on('error', errorSpy);

    const pendingPlay = adapter.play();
    const abortCheck = expect(pendingPlay).rejects.toMatchObject({
      name: 'AbortError',
    });

    adapter.destroy();
    await abortCheck;

    expect(player.destroy).toHaveBeenCalledTimes(1);
    expect(slots[0]!.parentNode).toBeNull();

    // Advancing timers should neither poll nor trigger play timeout.
    player.currentTime = 99;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seekSpy).not.toHaveBeenCalled();

    // Post-destroy callbacks are ignored.
    player.emitError(150);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('suppresses startup, duplicate, ended, and pending-play PAUSED transitions and emits pause only after PLAYING', async () => {
    const { adapter, loadAndReady } = setupHarness();
    const pauses: number[] = [];
    const plays: number[] = [];
    adapter.on('pause', () => pauses.push(1));
    adapter.on('play', () => plays.push(1));

    const player = await loadAndReady();

    // UNSTARTED -> PAUSED must not emit pause.
    player.emitState(2);
    expect(pauses).toEqual([]);

    // CUED -> PAUSED must not emit pause.
    player.emitState(5);
    player.emitState(2);
    expect(pauses).toEqual([]);

    // While play() is pending (including BUFFERING -> PAUSED), must not emit pause or clear intendedPlaying.
    const playPromise = adapter.play();
    player.emitState(3); // BUFFERING
    player.emitState(2); // PAUSED during pending play
    expect(pauses).toEqual([]);

    player.emitState(1); // PLAYING resolves play()
    await expect(playPromise).resolves.toBeUndefined();
    expect(plays).toEqual([1]);

    // PLAYING -> PAUSED emits pause; duplicate PAUSED does not.
    player.emitState(2);
    player.emitState(2);
    expect(pauses).toEqual([1]);

    // ENDED -> PAUSED must not emit pause.
    player.emitState(0);
    player.emitState(2);
    expect(pauses).toEqual([1]);

    adapter.destroy();
  });
});
