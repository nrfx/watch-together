import type { VideoSource } from '@watch-together/shared';
import type { PlayerAdapter, PlayerEventMap, PlayerEventName } from './types';

type ListenerStore = {
  [K in PlayerEventName]: Set<PlayerEventMap[K]>;
};

export interface YouTubePlayerLike {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead?: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState?(): number;
  getIframe?(): HTMLIFrameElement | null;
  destroy(): void;
}

export interface YouTubeNamespaceLike {
  Player: new (
    element: HTMLElement | string,
    options: {
      width?: string | number;
      height?: string | number;
      videoId?: string;
      playerVars?: {
        playsinline?: 0 | 1;
        enablejsapi?: 0 | 1;
        origin?: string;
        rel?: 0 | 1;
        iv_load_policy?: 1 | 3;
        controls?: 0 | 1;
        fs?: 0 | 1;
        autoplay?: 0 | 1;
        start?: number;
      };
      events?: {
        onReady?: (event: { target: YouTubePlayerLike }) => void;
        onStateChange?: (event: { data: number; target: YouTubePlayerLike }) => void;
        onError?: (event: { data: number; target: YouTubePlayerLike }) => void;
        onAutoplayBlocked?: (event: { target: YouTubePlayerLike }) => void;
      };
    },
  ) => YouTubePlayerLike;
  PlayerState?: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

export type YouTubeAdapterOptions = {
  loadApi?: () => Promise<YouTubeNamespaceLike>;
  createElement?: (tagName: 'div') => HTMLElement;
  pollIntervalMs?: number;
  playTimeoutMs?: number;
  apiTimeoutMs?: number;
  origin?: string;
  now?: () => number;
};

type PendingPlay = {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type YouTubeWindow = Window & {
  YT?: YouTubeNamespaceLike;
  onYouTubeIframeAPIReady?: () => void;
};

const YOUTUBE_IFRAME_API_URL = 'https://www.youtube.com/iframe_api';
const DEFAULT_API_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 300;
const DEFAULT_PLAY_TIMEOUT_MS = 3_500;
const PENDING_SEEK_MATCH_SEC = 1.5;
const MANUAL_SEEK_THRESHOLD_SEC = 1.2;
const AD_MIN_MAIN_DURATION_SEC = 60;
const AD_MAX_DURATION_SEC = 120;
const AD_ENTER_DURATION_RATIO = 0.5;
const AD_EXIT_DURATION_RATIO = 0.8;

const YT_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

let youtubeApiPromise: Promise<YouTubeNamespaceLike> | null = null;

function createNamedError(name: 'NotAllowedError' | 'AbortError', message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

export function mapYouTubeError(code: number): string {
  switch (code) {
    case 2:
      return 'Неверная ссылка или ID видео YouTube.';
    case 5:
      return 'Ошибка воспроизведения видео YouTube в HTML5-плеере.';
    case 100:
      return 'Видео YouTube недоступно, удалено или скрыто.';
    case 101:
    case 150:
      return 'Автор запретил встраивание этого видео YouTube.';
    case 153:
      return 'Ошибка конфигурации плеера YouTube (отсутствует HTTP Referer).';
    default:
      return `Ошибка YouTube-плеера (код ${code}).`;
  }
}

function loadYouTubeApi(timeoutMs: number): Promise<YouTubeNamespaceLike> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(
      new Error('YouTube IFrame API недоступен вне браузера.'),
    );
  }

  const win = window as YouTubeWindow;
  if (win.YT?.Player) {
    return Promise.resolve(win.YT);
  }

  if (youtubeApiPromise) {
    return youtubeApiPromise;
  }

  youtubeApiPromise = new Promise<YouTubeNamespaceLike>((resolve, reject) => {
    let settled = false;
    let script: HTMLScriptElement | null = null;
    const prevReady = win.onYouTubeIframeAPIReady;

    const cleanup = () => {
      clearTimeout(timer);
      if (script) {
        script.onerror = null;
      }
      if (win.onYouTubeIframeAPIReady === handleReady) {
        win.onYouTubeIframeAPIReady = prevReady;
      }
    };

    const fail = (err: Error, removeScript: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (removeScript && script && typeof script.remove === 'function') {
        script.remove();
      }
      youtubeApiPromise = null;
      reject(err);
    };

    const handleReady = () => {
      if (typeof prevReady === 'function') {
        try {
          prevReady();
        } catch {
          // Do not let an unrelated handler break YouTube API initialization.
        }
      }
      if (settled) return;
      if (win.YT?.Player) {
        settled = true;
        cleanup();
        resolve(win.YT);
      } else {
        fail(new Error('YouTube IFrame API загрузился некорректно.'), false);
      }
    };

    const timer = setTimeout(() => {
      fail(new Error('Превышено время ожидания загрузки YouTube IFrame API.'), true);
    }, timeoutMs);

    win.onYouTubeIframeAPIReady = handleReady;

    const existing =
      typeof document.querySelector === 'function'
        ? document.querySelector<HTMLScriptElement>(
            `script[src="${YOUTUBE_IFRAME_API_URL}"]`,
          )
        : null;

    if (existing) {
      script = existing;
      existing.onerror = () => {
        fail(new Error('Не удалось загрузить скрипт YouTube IFrame API.'), true);
      };
      return;
    }

    script = document.createElement('script');
    script.src = YOUTUBE_IFRAME_API_URL;
    script.async = true;
    script.onerror = () => {
      fail(new Error('Не удалось загрузить скрипт YouTube IFrame API.'), true);
    };

    const host = document.head ?? document.documentElement;
    if (!host || typeof host.appendChild !== 'function') {
      fail(new Error('Не удалось добавить скрипт YouTube IFrame API на страницу.'), true);
      return;
    }
    host.appendChild(script);
  });

  return youtubeApiPromise;
}

export class YouTubePlayerAdapter implements PlayerAdapter {
  readonly #container: HTMLElement;
  readonly #loadApi: () => Promise<YouTubeNamespaceLike>;
  readonly #createElement: (tagName: 'div') => HTMLElement;
  readonly #pollIntervalMs: number;
  readonly #playTimeoutMs: number;
  readonly #origin: string | undefined;
  readonly #now: () => number;

  readonly #listeners: ListenerStore = {
    ready: new Set(),
    play: new Set(),
    pause: new Set(),
    seek: new Set(),
    buffering: new Set(),
    ad: new Set(),
    ended: new Set(),
    error: new Set(),
  };

  #player: YouTubePlayerLike | null = null;
  #slot: HTMLElement | null = null;
  #pollTimer: ReturnType<typeof setInterval> | null = null;
  #pendingPlay: PendingPlay | null = null;
  #resolvePendingLoad: (() => void) | null = null;

  #loadToken = 0;
  #ready = false;
  #destroyed = false;
  #playerState: number = YT_STATE.UNSTARTED;
  #intendedPlaying = false;
  #suppressNextPausedQuirk = false;
  #buffering = false;
  #inAd = false;
  #mainDuration = 0;
  #pendingSeekTargetSec: number | null = null;
  #lastPolledTime = 0;
  #lastPollMs = 0;
  #fatalError: string | null = null;

  constructor(container: HTMLElement, options: YouTubeAdapterOptions = {}) {
    this.#container = container;
    const apiTimeoutMs = options.apiTimeoutMs ?? DEFAULT_API_TIMEOUT_MS;
    this.#loadApi = options.loadApi ?? (() => loadYouTubeApi(apiTimeoutMs));
    this.#createElement =
      options.createElement ?? ((tagName) => document.createElement(tagName));
    this.#pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.#playTimeoutMs = options.playTimeoutMs ?? DEFAULT_PLAY_TIMEOUT_MS;
    this.#origin = options.origin;
    this.#now = options.now ?? (() => Date.now());
  }

  on<K extends PlayerEventName>(event: K, cb: PlayerEventMap[K]): () => void {
    this.#listeners[event].add(cb);
    return () => {
      this.#listeners[event].delete(cb);
    };
  }

  #emit<K extends PlayerEventName>(
    event: K,
    ...args: Parameters<PlayerEventMap[K]>
  ): void {
    for (const cb of this.#listeners[event]) {
      (cb as (...a: Parameters<PlayerEventMap[K]>) => void)(...args);
    }
  }

  #resolveOrigin(): string | undefined {
    if (this.#origin) return this.#origin;
    if (
      typeof window !== 'undefined' &&
      window.location?.origin &&
      window.location.origin !== 'null'
    ) {
      return window.location.origin;
    }
    return undefined;
  }

  #applyIframeAttributes(player: YouTubePlayerLike): void {
    const iframe =
      player.getIframe?.() ??
      (typeof this.#container.querySelector === 'function'
        ? this.#container.querySelector('iframe')
        : null);
    if (!iframe || typeof iframe.setAttribute !== 'function') return;
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
  }

  #safeGetCurrentTime(): number {
    if (!this.#player) return 0;
    try {
      const value = this.#player.getCurrentTime();
      return Number.isFinite(value) && value >= 0 ? value : 0;
    } catch {
      return 0;
    }
  }

  #safeGetDuration(): number {
    if (!this.#player) return 0;
    try {
      const value = this.#player.getDuration();
      return Number.isFinite(value) && value >= 0 ? value : 0;
    } catch {
      return 0;
    }
  }

  #setBuffering(next: boolean): void {
    if (this.#buffering === next) return;
    this.#buffering = next;
    this.#emit('buffering', next);
  }

  #syncPollClock(nowMs: number): void {
    if (
      this.#playerState === YT_STATE.PLAYING &&
      this.#pendingSeekTargetSec === null
    ) {
      const dtSec = Math.max(0, (nowMs - this.#lastPollMs) / 1000);
      this.#lastPolledTime += dtSec;
    }
    this.#lastPollMs = nowMs;
  }

  #updateAdHeuristic(): void {
    const rawDuration = this.#safeGetDuration();
    if (rawDuration <= 0) return;

    if (this.#inAd) {
      if (
        this.#mainDuration > 0 &&
        rawDuration >= this.#mainDuration * AD_EXIT_DURATION_RATIO
      ) {
        this.#inAd = false;
        this.#mainDuration = Math.max(this.#mainDuration, rawDuration);
        this.#emit('ad', false);
      }
      return;
    }

    if (
      this.#playerState === YT_STATE.PLAYING &&
      this.#mainDuration > AD_MIN_MAIN_DURATION_SEC &&
      rawDuration < this.#mainDuration * AD_ENTER_DURATION_RATIO &&
      rawDuration <= AD_MAX_DURATION_SEC
    ) {
      this.#inAd = true;
      this.#emit('ad', true);
      return;
    }

    if (rawDuration > AD_MIN_MAIN_DURATION_SEC) {
      this.#mainDuration = Math.max(this.#mainDuration, rawDuration);
    }
  }

  #startPolling(): void {
    this.#stopPolling();
    this.#pollTimer = setInterval(() => {
      this.#poll();
    }, this.#pollIntervalMs);
  }

  #stopPolling(): void {
    if (this.#pollTimer !== null) {
      clearInterval(this.#pollTimer);
      this.#pollTimer = null;
    }
  }

  #poll(): void {
    if (this.#destroyed || !this.#player) return;

    const nowMs = this.#now();
    const dtSec = Math.max(0, (nowMs - this.#lastPollMs) / 1000);
    this.#lastPollMs = nowMs;

    const time = this.#safeGetCurrentTime();
    this.#updateAdHeuristic();

    const expected =
      this.#playerState === YT_STATE.PLAYING
        ? this.#lastPolledTime + dtSec
        : this.#lastPolledTime;
    this.#lastPolledTime = time;

    if (this.#pendingSeekTargetSec !== null) {
      const target = this.#pendingSeekTargetSec;
      if (Math.abs(time - target) <= PENDING_SEEK_MATCH_SEC) {
        this.#pendingSeekTargetSec = null;
        this.#emit('seek', time);
        return;
      }
      if (Math.abs(time - expected) > MANUAL_SEEK_THRESHOLD_SEC) {
        // User manually scrubbed elsewhere before the pending programmatic seek finished.
        this.#pendingSeekTargetSec = null;
        this.#suppressNextPausedQuirk = false;
        this.#emit('seek', time);
        return;
      }
      // Keep pending target on stale pre-seek ticks near expected time.
      return;
    }

    if (Math.abs(time - expected) > MANUAL_SEEK_THRESHOLD_SEC) {
      this.#emit('seek', time);
    }
  }

  #resolvePendingPlay(): void {
    const pending = this.#pendingPlay;
    if (!pending) return;
    this.#pendingPlay = null;
    clearTimeout(pending.timer);
    pending.resolve();
  }

  #rejectPendingPlay(err: Error): void {
    const pending = this.#pendingPlay;
    if (!pending) return;
    this.#pendingPlay = null;
    clearTimeout(pending.timer);
    pending.reject(err);
  }

  #teardownPlayer(abortMessage: string): void {
    this.#loadToken += 1;
    this.#stopPolling();

    const resolveLoad = this.#resolvePendingLoad;
    this.#resolvePendingLoad = null;
    resolveLoad?.();

    this.#rejectPendingPlay(createNamedError('AbortError', abortMessage));

    const player = this.#player;
    this.#player = null;
    if (player) {
      player.destroy();
    }

    const slot = this.#slot;
    this.#slot = null;
    if (slot) {
      if (typeof slot.remove === 'function') {
        slot.remove();
      } else if (
        slot.parentNode === this.#container &&
        typeof this.#container.removeChild === 'function'
      ) {
        this.#container.removeChild(slot);
      }
    }

    this.#ready = false;
    this.#playerState = YT_STATE.UNSTARTED;
    this.#intendedPlaying = false;
    this.#suppressNextPausedQuirk = false;
    this.#buffering = false;
    this.#inAd = false;
    this.#mainDuration = 0;
    this.#pendingSeekTargetSec = null;
    this.#lastPolledTime = 0;
    this.#lastPollMs = 0;
    this.#fatalError = null;
  }

  #handleStateChange(state: number): void {
    if (state === YT_STATE.PLAYING) {
      // YouTube seekTo() triggers PLAYING even when the player was intended paused.
      if (!this.#intendedPlaying && this.#pendingSeekTargetSec !== null) {
        this.#suppressNextPausedQuirk = true;
        this.#player?.pauseVideo();
        return;
      }

      this.#syncPollClock(this.#now());
      this.#intendedPlaying = true;
      this.#suppressNextPausedQuirk = false;
      this.#playerState = YT_STATE.PLAYING;
      this.#setBuffering(false);
      this.#updateAdHeuristic();
      this.#emit('play');
      this.#resolvePendingPlay();
      return;
    }

    if (state === YT_STATE.PAUSED) {
      const prevState = this.#playerState;
      this.#syncPollClock(this.#now());
      this.#playerState = YT_STATE.PAUSED;
      this.#setBuffering(false);
      if (this.#suppressNextPausedQuirk) {
        this.#suppressNextPausedQuirk = false;
        return;
      }
      if (this.#pendingPlay) {
        return;
      }
      this.#intendedPlaying = false;
      if (
        prevState === YT_STATE.UNSTARTED ||
        prevState === YT_STATE.CUED ||
        prevState === YT_STATE.PAUSED ||
        prevState === YT_STATE.ENDED
      ) {
        return;
      }
      this.#emit('pause');
      return;
    }

    if (state === YT_STATE.BUFFERING) {
      this.#syncPollClock(this.#now());
      this.#playerState = YT_STATE.BUFFERING;
      this.#setBuffering(true);
      return;
    }

    if (state === YT_STATE.ENDED) {
      this.#syncPollClock(this.#now());
      this.#playerState = YT_STATE.ENDED;
      this.#suppressNextPausedQuirk = false;
      if (!this.#pendingPlay) {
        this.#intendedPlaying = false;
      }
      this.#setBuffering(false);
      this.#emit('ended');
      return;
    }

    this.#syncPollClock(this.#now());
    this.#playerState = state;
    this.#setBuffering(false);
  }

  async load(source: VideoSource): Promise<void> {
    if (this.#destroyed) return;
    this.#teardownPlayer('Воспроизведение отменено загрузкой нового видео.');
    const token = this.#loadToken;

    const videoId = source.videoId?.trim();
    if (!videoId) {
      const message = mapYouTubeError(2);
      this.#emit('error', { code: 'YT_2', message });
      throw new Error(message);
    }

    const YT = await this.#loadApi();
    if (this.#destroyed || token !== this.#loadToken) return;

    const slot = this.#createElement('div');
    this.#slot = slot;
    if (typeof this.#container.appendChild === 'function') {
      this.#container.appendChild(slot);
    }

    const origin = this.#resolveOrigin();
    const startSec =
      source.startSec !== undefined &&
      Number.isFinite(source.startSec) &&
      source.startSec > 0
        ? Math.floor(source.startSec)
        : 0;

    await new Promise<void>((resolve, reject) => {
      let loadSettled = false;

      const finishLoad = () => {
        if (loadSettled) return;
        loadSettled = true;
        if (this.#resolvePendingLoad === finishLoad) {
          this.#resolvePendingLoad = null;
        }
        resolve();
      };

      const failLoad = (err: Error) => {
        if (loadSettled) return;
        loadSettled = true;
        if (this.#resolvePendingLoad === finishLoad) {
          this.#resolvePendingLoad = null;
        }
        reject(err);
      };

      this.#resolvePendingLoad = finishLoad;

      const ensurePlayer = (target?: YouTubePlayerLike) => {
        if (!this.#player && target) {
          this.#player = target;
        }
        return this.#player;
      };

      let player: YouTubePlayerLike;
      try {
        player = new YT.Player(slot, {
          width: '100%',
          height: '100%',
          videoId,
          playerVars: {
            playsinline: 1,
            enablejsapi: 1,
            ...(origin ? { origin } : {}),
            rel: 0,
            iv_load_policy: 3,
            controls: 1,
            fs: 0,
            autoplay: 0,
            ...(startSec > 0 ? { start: startSec } : {}),
          },
          events: {
            onReady: (event) => {
              if (this.#destroyed || token !== this.#loadToken) return;
              const active = ensurePlayer(event?.target);
              if (active) {
                this.#applyIframeAttributes(active);
              }
              this.#ready = true;
              this.#lastPolledTime = this.#safeGetCurrentTime();
              this.#lastPollMs = this.#now();
              this.#updateAdHeuristic();
              this.#startPolling();
              this.#emit('ready');
              finishLoad();
            },
            onStateChange: (event) => {
              if (this.#destroyed || token !== this.#loadToken) return;
              ensurePlayer(event?.target);
              this.#handleStateChange(event.data);
            },
            onError: (event) => {
              if (this.#destroyed || token !== this.#loadToken) return;
              ensurePlayer(event?.target);
              const code = event?.data ?? 0;
              const message = mapYouTubeError(code);
              this.#fatalError = message;
              this.#emit('error', { code: `YT_${code}`, message });
              if (!loadSettled) {
                failLoad(new Error(message));
              }
              this.#rejectPendingPlay(createNamedError('AbortError', message));
            },
            onAutoplayBlocked: (event) => {
              if (this.#destroyed || token !== this.#loadToken) return;
              ensurePlayer(event?.target);
              this.#intendedPlaying = false;
              this.#rejectPendingPlay(
                createNamedError(
                  'NotAllowedError',
                  'Браузер заблокировал автовоспроизведение YouTube.',
                ),
              );
            },
          },
        });
      } catch (err) {
        failLoad(
          err instanceof Error
            ? err
            : new Error('Не удалось инициализировать YouTube-плеер.'),
        );
        return;
      }

      if (this.#destroyed || token !== this.#loadToken) {
        player.destroy();
        finishLoad();
        return;
      }

      this.#player = player;
      this.#applyIframeAttributes(player);
    });
  }

  play(): Promise<void> {
    if (this.#destroyed || !this.#player) {
      return Promise.reject(
        createNamedError('AbortError', 'YouTube-плеер не готов.'),
      );
    }
    if (this.#fatalError !== null) {
      return Promise.reject(createNamedError('AbortError', this.#fatalError));
    }

    this.#intendedPlaying = true;
    this.#suppressNextPausedQuirk = false;

    if (this.#playerState === YT_STATE.PLAYING) {
      return Promise.resolve();
    }

    if (this.#pendingPlay) {
      return this.#pendingPlay.promise;
    }

    let resolvePlay!: () => void;
    let rejectPlay!: (err: Error) => void;
    const promise = new Promise<void>((resolve, reject) => {
      resolvePlay = resolve;
      rejectPlay = reject;
    });

    const timer = setTimeout(() => {
      if (this.#pendingPlay?.timer !== timer) return;
      this.#pendingPlay = null;
      this.#intendedPlaying = false;
      rejectPlay(
        createNamedError(
          'NotAllowedError',
          'Браузер заблокировал автовоспроизведение YouTube.',
        ),
      );
    }, this.#playTimeoutMs);

    this.#pendingPlay = {
      promise,
      resolve: resolvePlay,
      reject: rejectPlay,
      timer,
    };

    try {
      this.#player.playVideo();
    } catch (err) {
      this.#rejectPendingPlay(
        err instanceof Error
          ? err
          : createNamedError('AbortError', 'Не удалось запустить воспроизведение YouTube.'),
      );
    }

    return promise;
  }

  pause(): void {
    this.#intendedPlaying = false;
    this.#suppressNextPausedQuirk = false;
    this.#rejectPendingPlay(
      createNamedError('AbortError', 'Воспроизведение отменено паузой.'),
    );
    this.#player?.pauseVideo();
  }

  seek(sec: number): void {
    if (!this.#player) return;
    const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
    const duration = this.#safeGetDuration();
    const clamped =
      duration > 0.2 ? Math.min(safe, Math.max(0, duration - 0.1)) : safe;
    if (this.#pendingSeekTargetSec === null) {
      this.#lastPolledTime = this.#safeGetCurrentTime();
      this.#lastPollMs = this.#now();
    }
    this.#pendingSeekTargetSec = clamped;
    this.#player.seekTo(clamped, true);
  }

  getTime(): number {
    return this.#safeGetCurrentTime();
  }

  getDuration(): number {
    return this.#safeGetDuration();
  }

  getPlaybackState(): {
    paused: boolean;
    readyState: number;
    playbackRate: 1;
    seeking: boolean;
  } {
    const readyState = !this.#ready
      ? 0
      : this.#playerState === YT_STATE.BUFFERING
        ? 2
        : 4;
    return {
      paused: this.#playerState !== YT_STATE.PLAYING,
      readyState,
      playbackRate: 1,
      seeking: this.#pendingSeekTargetSec !== null,
    };
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#teardownPlayer('YouTube-плеер уничтожен.');
    for (const set of Object.values(this.#listeners)) {
      set.clear();
    }
  }
}
