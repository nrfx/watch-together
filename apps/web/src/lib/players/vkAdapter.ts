import type { VideoSource } from '@watch-together/shared';
import type {
  PlayerAdapter,
  PlayerDebugLogger,
  PlayerEventMap,
  PlayerEventName,
  PlayerPlaybackState,
} from './types';

export type VkEventPayload = {
  state?: string;
  volume?: number;
  muted?: boolean;
  time?: number;
  duration?: number;
  quality?: number | string;
  errorCode?: number | string | null;
  videoId?: string | number;
  section?: string;
};

export type VkPlayerLike = {
  play(): void;
  pause(): void;
  seek(time: number): void;
  getCurrentTime(): number;
  getDuration(): number;
  getState?(): string;
  getErrorCode?(): number | string | null;
  on(event: string, handler: (payload?: VkEventPayload) => void): void;
  off(event: string, handler: (payload?: VkEventPayload) => void): void;
  destroy(): void;
};

export type VkApiFactory = (iframe: HTMLIFrameElement) => VkPlayerLike;

export type VkAdapterOptions = {
  loadApi?: () => Promise<VkApiFactory>;
  onDebug?: PlayerDebugLogger;
  initTimeoutMs?: number;
  playTimeoutMs?: number;
  stallCheckIntervalMs?: number;
  stallThresholdMs?: number;
};

type ListenerStore = {
  [K in PlayerEventName]: Set<PlayerEventMap[K]>;
};

type PendingPlay = {
  promise: Promise<void>;
  resolve: () => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type PendingLoadSettle = {
  resolve: () => void;
  reject: (reason: Error) => void;
};

type VkGlobalWindow = {
  VK?: {
    VideoPlayer?: VkApiFactory;
  };
};

const VK_API_SCRIPT_URL = 'https://vkvideo.ru/js/api/videoplayer.js';
const VK_API_LOAD_TIMEOUT_MS = 15_000;
const DEFAULT_INIT_TIMEOUT_MS = 12_000;
const DEFAULT_PLAY_TIMEOUT_MS = 3_500;
const DEFAULT_STALL_CHECK_INTERVAL_MS = 500;
const DEFAULT_STALL_THRESHOLD_MS = 2_000;
const MAX_RAW_VK_MESSAGES = 30;
const IFRAME_ALLOW_ATTR =
  'autoplay; encrypted-media; fullscreen; picture-in-picture; screen-wake-lock';

let vkApiPromise: Promise<VkApiFactory> | null = null;

function createDomError(name: 'NotAllowedError' | 'AbortError', message: string): Error {
  if (typeof DOMException === 'function') {
    return new DOMException(message, name);
  }
  const error = new Error(message);
  error.name = name;
  return error;
}

function removeElement(el: HTMLElement): void {
  if (typeof el.remove === 'function') {
    el.remove();
    return;
  }
  el.parentNode?.removeChild(el);
}

function getGlobalVkFactory(): VkApiFactory | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as unknown as VkGlobalWindow).VK?.VideoPlayer;
  return typeof candidate === 'function' ? candidate : null;
}

function loadVkApi(onDebug?: PlayerDebugLogger): Promise<VkApiFactory> {
  const existing = getGlobalVkFactory();
  if (existing) {
    onDebug?.({ adapter: 'vk', stage: 'api_loaded', details: { cached: true } });
    return Promise.resolve(existing);
  }
  if (vkApiPromise) {
    onDebug?.({ adapter: 'vk', stage: 'api_script_reused', details: { inFlight: true } });
    return vkApiPromise;
  }

  vkApiPromise = new Promise<VkApiFactory>((resolve, reject) => {
    if (typeof document === 'undefined') {
      vkApiPromise = null;
      onDebug?.({ adapter: 'vk', stage: 'api_load_error', details: { reason: 'no_dom' } });
      reject(new Error('VK VideoPlayer API недоступен вне браузера.'));
      return;
    }

    let settled = false;
    let scriptEl: HTMLScriptElement | null = null;
    let createdScript = false;

    const cleanup = () => {
      clearTimeout(timeoutId);
      if (scriptEl) {
        scriptEl.removeEventListener('load', onLoad);
        scriptEl.removeEventListener('error', onError);
      }
    };

    const fail = (message: string, reason: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (createdScript && scriptEl) {
        removeElement(scriptEl);
      }
      vkApiPromise = null;
      onDebug?.({
        adapter: 'vk',
        stage: 'api_load_error',
        details: { reason, message, scriptUrl: VK_API_SCRIPT_URL },
      });
      reject(new Error(message));
    };

    const onLoad = () => {
      if (settled) return;
      const factory = getGlobalVkFactory();
      if (!factory) {
        fail(
          'Скрипт VK VideoPlayer загрузился, но window.VK.VideoPlayer не найден.',
          'missing_global',
        );
        return;
      }
      settled = true;
      cleanup();
      onDebug?.({ adapter: 'vk', stage: 'api_loaded', details: { cached: false } });
      resolve(factory);
    };

    const onError = () => {
      fail('Не удалось загрузить скрипт VK VideoPlayer API.', 'script_error');
    };

    const timeoutId = setTimeout(() => {
      fail('Превышено время ожидания загрузки VK VideoPlayer API (15 с).', 'timeout');
    }, VK_API_LOAD_TIMEOUT_MS);

    const existingScript =
      typeof document.querySelector === 'function'
        ? document.querySelector<HTMLScriptElement>(
            `script[src="${VK_API_SCRIPT_URL}"]`,
          )
        : null;

    if (existingScript) {
      onDebug?.({ adapter: 'vk', stage: 'api_script_reused', details: { inFlight: false } });
      scriptEl = existingScript;
      scriptEl.addEventListener('load', onLoad);
      scriptEl.addEventListener('error', onError);
      const readyNow = getGlobalVkFactory();
      if (readyNow) {
        settled = true;
        cleanup();
        onDebug?.({ adapter: 'vk', stage: 'api_loaded', details: { cached: true } });
        resolve(readyNow);
      }
      return;
    }

    onDebug?.({
      adapter: 'vk',
      stage: 'api_script_injected',
      details: { scriptUrl: VK_API_SCRIPT_URL },
    });
    scriptEl = document.createElement('script');
    createdScript = true;
    scriptEl.src = VK_API_SCRIPT_URL;
    scriptEl.async = true;
    scriptEl.addEventListener('load', onLoad);
    scriptEl.addEventListener('error', onError);
    (document.head ?? document.documentElement ?? document.body).appendChild(scriptEl);
  });

  return vkApiPromise;
}

function buildVkEmbedUrl(source: VideoSource): string {
  let url: URL;
  if (source.embedUrl) {
    const normalized = source.embedUrl.startsWith('//')
      ? `https:${source.embedUrl}`
      : source.embedUrl;
    url = new URL(normalized);
  } else if (source.ownerId && source.videoId) {
    url = new URL('https://vkvideo.ru/video_ext.php');
    url.searchParams.set('oid', source.ownerId);
    url.searchParams.set('id', source.videoId);
  } else {
    throw new Error(
      'Некорректный источник VK Видео: отсутствует ссылка встраивания (embedUrl) или параметры oid/id.',
    );
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Поддерживаются только ссылки http:// и https:// для VK Видео.');
  }

  // js_api=1 must be present from the very first iframe navigation.
  url.searchParams.set('js_api', '1');

  const trimmedHash = source.hash?.trim();
  if (trimmedHash && !url.searchParams.get('hash')?.trim()) {
    url.searchParams.set('hash', trimmedHash);
  }

  if (
    source.startSec !== undefined &&
    Number.isFinite(source.startSec) &&
    Math.floor(source.startSec) > 0 &&
    !url.searchParams.has('t')
  ) {
    url.searchParams.set('t', String(Math.floor(source.startSec)));
  }

  return url.toString();
}

function formatVkErrorMessage(rawCode: string): string {
  if (rawCode === 'UNKNOWN') {
    return 'Не удалось воспроизвести VK Видео. Возможно, видео удалено, ограничено настройками приватности, запрещено встраивание или отсутствует параметр hash.';
  }
  return `Ошибка VK Видео (код ${rawCode}). Возможно, видео недоступно, запрещено встраивание или отсутствует параметр hash.`;
}

export class VkPlayerAdapter implements PlayerAdapter {
  readonly #container: HTMLElement;
  readonly #loadApi: () => Promise<VkApiFactory>;
  readonly #onDebug?: PlayerDebugLogger;
  readonly #initTimeoutMs: number;
  readonly #playTimeoutMs: number;
  readonly #stallCheckIntervalMs: number;
  readonly #stallThresholdMs: number;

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

  #iframe: HTMLIFrameElement | null = null;
  #iframeLoadCleanup: (() => void) | null = null;
  #iframePendingTimer: ReturnType<typeof setTimeout> | null = null;
  #rawMessageCleanup: (() => void) | null = null;
  #rawMessagesSeen = 0;
  #rawMessagesLogged = 0;
  #rawTimeupdateCount = 0;
  #player: VkPlayerLike | null = null;
  #playerHandlers: Array<[string, (payload?: VkEventPayload) => void]> = [];

  #initTimer: ReturnType<typeof setTimeout> | null = null;
  #watchdogTimer: ReturnType<typeof setInterval> | null = null;
  #pendingPlay: PendingPlay | null = null;
  #pendingLoadSettle: PendingLoadSettle | null = null;

  #state = 'uninited';
  #currentTime = 0;
  #duration = 0;
  #lastTimeupdateMs = 0;
  #ready = false;
  #seeking = false;
  #isBuffering = false;
  #inAd = false;
  #loadToken = 0;
  #destroyed = false;
  #fatalError: string | null = null;

  constructor(container: HTMLElement, options: VkAdapterOptions = {}) {
    this.#container = container;
    this.#onDebug = options.onDebug;
    this.#loadApi = options.loadApi ?? (() => loadVkApi(this.#onDebug));
    this.#initTimeoutMs = options.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
    this.#playTimeoutMs = options.playTimeoutMs ?? DEFAULT_PLAY_TIMEOUT_MS;
    this.#stallCheckIntervalMs =
      options.stallCheckIntervalMs ?? DEFAULT_STALL_CHECK_INTERVAL_MS;
    this.#stallThresholdMs = options.stallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS;
  }

  #debug(stage: string, details?: Record<string, unknown>): void {
    this.#onDebug?.({
      adapter: 'vk',
      stage,
      ...(details ? { details } : {}),
    });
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

  #syncFromPayload(payload?: VkEventPayload): void {
    if (!payload) return;
    if (typeof payload.state === 'string' && payload.state.length > 0) {
      this.#state = payload.state;
    }
    if (
      typeof payload.time === 'number' &&
      Number.isFinite(payload.time) &&
      payload.time >= 0
    ) {
      this.#currentTime = payload.time;
    }
    if (
      typeof payload.duration === 'number' &&
      Number.isFinite(payload.duration) &&
      payload.duration >= 0
    ) {
      this.#duration = payload.duration;
    }
  }

  #setBuffering(isBuffering: boolean): void {
    if (this.#isBuffering === isBuffering) return;
    this.#isBuffering = isBuffering;
    this.#emit('buffering', isBuffering);
  }

  #setAd(inAd: boolean): void {
    if (this.#inAd === inAd) return;
    this.#inAd = inAd;
    this.#emit('ad', inAd);
  }

  #clearInitTimeout(): void {
    if (this.#initTimer !== null) {
      clearTimeout(this.#initTimer);
      this.#initTimer = null;
    }
  }

  #clearWatchdog(): void {
    if (this.#watchdogTimer !== null) {
      clearInterval(this.#watchdogTimer);
      this.#watchdogTimer = null;
    }
  }

  #startWatchdog(): void {
    this.#clearWatchdog();
    this.#watchdogTimer = setInterval(() => {
      if (this.#destroyed || !this.#player) return;
      if (this.#state !== 'playing' || this.#inAd) return;
      if (this.#lastTimeupdateMs <= 0) return;
      if (Date.now() - this.#lastTimeupdateMs > this.#stallThresholdMs) {
        this.#setBuffering(true);
      }
    }, this.#stallCheckIntervalMs);
  }

  #resolvePendingPlay(): void {
    const pending = this.#pendingPlay;
    if (!pending) return;
    this.#pendingPlay = null;
    clearTimeout(pending.timer);
    pending.resolve();
  }

  #rejectPendingPlay(error: Error): void {
    const pending = this.#pendingPlay;
    if (!pending) return;
    this.#pendingPlay = null;
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  #clearIframePendingTimer(): void {
    if (this.#iframePendingTimer !== null) {
      clearTimeout(this.#iframePendingTimer);
      this.#iframePendingTimer = null;
    }
  }

  #detachRawMessageSpy(): void {
    if (this.#rawMessageCleanup) {
      this.#rawMessageCleanup();
      this.#rawMessageCleanup = null;
    }
  }

  #attachRawMessageSpy(token: number): void {
    this.#detachRawMessageSpy();
    if (!this.#onDebug) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return;
    }
    const onMessage = (event: MessageEvent) => {
      if (this.#destroyed || token !== this.#loadToken) return;
      const origin = typeof event.origin === 'string' ? event.origin : '';
      const fromVkOrigin =
        origin.includes('vkvideo.') ||
        origin.includes('vk.com') ||
        origin.includes('vk.ru');
      const fromVkIframe =
        this.#iframe !== null &&
        event.source !== null &&
        event.source === this.#iframe.contentWindow;
      if (!fromVkOrigin && !fromVkIframe) return;

      this.#rawMessagesSeen += 1;
      const rawData = event.data as Record<string, unknown> | string | null | undefined;
      const eventName =
        typeof rawData === 'object' && rawData !== null && 'event' in rawData
          ? String(rawData.event)
          : null;
      if (eventName === 'timeupdate') {
        this.#rawTimeupdateCount += 1;
        return;
      }
      if (this.#rawMessagesLogged >= MAX_RAW_VK_MESSAGES) return;
      this.#rawMessagesLogged += 1;

      let summary: unknown = null;
      try {
        summary =
          typeof rawData === 'string'
            ? rawData.slice(0, 200)
            : rawData && typeof rawData === 'object'
              ? JSON.parse(JSON.stringify(rawData))
              : rawData;
      } catch {
        summary = String(rawData).slice(0, 200);
      }
      this.#debug('raw_message', {
        origin,
        eventName,
        fromVkIframe,
        data: summary,
      });
    };

    window.addEventListener('message', onMessage);
    this.#rawMessageCleanup = () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('message', onMessage);
      }
    };
  }

  #subscribePlayer(player: VkPlayerLike, token: number): void {
    const isStale = () => this.#destroyed || token !== this.#loadToken;

    const register = (event: string, handler: (payload?: VkEventPayload) => void) => {
      const wrapped = (payload?: VkEventPayload) => {
        if (isStale()) return;
        handler(payload);
      };
      this.#playerHandlers.push([event, wrapped]);
      player.on(event, wrapped);
    };

    register('inited', (payload) => {
      this.#syncFromPayload(payload);
      if (this.#state === 'uninited') {
        this.#state = 'unstarted';
      }
      this.#clearInitTimeout();
      this.#debug('event_inited', {
        state: this.#state,
        time: this.#currentTime,
        duration: this.#duration,
        videoId: payload?.videoId ?? null,
        quality: payload?.quality ?? null,
      });
      if (!this.#ready) {
        this.#ready = true;
        this.#emit('ready');
      }
      this.#pendingLoadSettle?.resolve();
    });

    register('started', (payload) => {
      this.#syncFromPayload(payload);
      this.#state = 'playing';
      this.#lastTimeupdateMs = Date.now();
      this.#setBuffering(false);
      this.#debug('event_started', { time: this.#currentTime, duration: this.#duration });
      this.#resolvePendingPlay();
      this.#emit('play');
    });

    register('resumed', (payload) => {
      this.#syncFromPayload(payload);
      this.#state = 'playing';
      this.#lastTimeupdateMs = Date.now();
      this.#setBuffering(false);
      this.#debug('event_resumed', { time: this.#currentTime, duration: this.#duration });
      this.#resolvePendingPlay();
      this.#emit('play');
    });

    register('paused', (payload) => {
      const prevState = this.#state;
      this.#syncFromPayload(payload);
      this.#state = 'paused';
      this.#setBuffering(false);
      this.#debug('event_paused', {
        time: this.#currentTime,
        prevState,
        pendingPlay: Boolean(this.#pendingPlay),
      });
      if (this.#pendingPlay) {
        return;
      }
      if (
        prevState === 'uninited' ||
        prevState === 'unstarted' ||
        prevState === 'paused' ||
        prevState === 'ended'
      ) {
        return;
      }
      this.#emit('pause');
    });

    register('seeked', (payload) => {
      this.#syncFromPayload(payload);
      this.#seeking = false;
      if (this.#state === 'playing') {
        this.#lastTimeupdateMs = Date.now();
      }
      this.#emit('seek', this.#currentTime);
    });

    register('timeupdate', (payload) => {
      this.#syncFromPayload(payload);
      this.#lastTimeupdateMs = Date.now();
      this.#setBuffering(false);
    });

    register('ended', (payload) => {
      this.#syncFromPayload(payload);
      this.#state = 'ended';
      this.#seeking = false;
      this.#setBuffering(false);
      this.#debug('event_ended', { time: this.#currentTime });
      this.#emit('ended');
    });

    register('adStarted', (payload) => {
      this.#syncFromPayload(payload);
      this.#setBuffering(false);
      this.#debug('event_ad_started', { section: payload?.section ?? null });
      this.#setAd(true);
    });

    register('adCompleted', (payload) => {
      this.#syncFromPayload(payload);
      this.#debug('event_ad_completed', { section: payload?.section ?? null });
      this.#setAd(false);
      this.#lastTimeupdateMs = Date.now();
    });

    register('autoplaySoundProhibited', (payload) => {
      this.#syncFromPayload(payload);
      this.#debug('event_autoplay_blocked', { state: this.#state, time: this.#currentTime });
      this.#rejectPendingPlay(
        createDomError(
          'NotAllowedError',
          'Браузер заблокировал автовоспроизведение VK Видео. Нажмите Play, чтобы запустить.',
        ),
      );
    });

    register('error', (payload) => {
      this.#syncFromPayload(payload);
      this.#state = 'error';
      this.#setBuffering(false);
      this.#clearInitTimeout();

      const rawCodeValue = payload?.errorCode ?? player.getErrorCode?.();
      const rawCode =
        rawCodeValue !== undefined &&
        rawCodeValue !== null &&
        String(rawCodeValue).trim() !== ''
          ? String(rawCodeValue).trim()
          : 'UNKNOWN';
      const code = `VK_${rawCode}`;
      const message = formatVkErrorMessage(rawCode);

      this.#fatalError = message;
      this.#debug('event_error', {
        code,
        rawErrorCode: rawCodeValue ?? null,
        state: this.#state,
        message,
      });
      this.#emit('error', { code, message });
      const err = new Error(message);
      this.#pendingLoadSettle?.reject(err);
      this.#rejectPendingPlay(createDomError('AbortError', message));
    });
  }

  #teardownPlayer(silent = false): void {
    this.#clearInitTimeout();
    this.#clearIframePendingTimer();
    this.#clearWatchdog();
    this.#detachRawMessageSpy();

    if (this.#iframeLoadCleanup) {
      this.#iframeLoadCleanup();
    }

    if (this.#pendingLoadSettle) {
      this.#pendingLoadSettle.resolve();
    }

    if (this.#player) {
      const player = this.#player;
      const handlers = this.#playerHandlers;
      this.#player = null;
      this.#playerHandlers = [];
      for (const [event, handler] of handlers) {
        try {
          player.off(event, handler);
        } catch {
          // Ignore teardown errors from detached VK player instances.
        }
      }
      try {
        player.destroy();
      } catch {
        // Ignore teardown errors from detached VK player instances.
      }
    }

    if (this.#iframe) {
      const iframe = this.#iframe;
      this.#iframe = null;
      removeElement(iframe);
    }

    this.#seeking = false;
    this.#state = 'uninited';
    this.#currentTime = 0;
    this.#duration = 0;
    this.#lastTimeupdateMs = 0;
    this.#ready = false;
    this.#fatalError = null;
    this.#rawMessagesSeen = 0;
    this.#rawMessagesLogged = 0;
    this.#rawTimeupdateCount = 0;

    if (silent) {
      this.#isBuffering = false;
      this.#inAd = false;
    } else {
      this.#setBuffering(false);
      this.#setAd(false);
    }
  }

  async load(source: VideoSource): Promise<void> {
    if (this.#destroyed) return;

    const token = ++this.#loadToken;
    this.#rejectPendingPlay(
      createDomError('AbortError', 'Загрузка нового видео VK отменила воспроизведение.'),
    );
    // Always destroy the previous player and mount a brand-new iframe to avoid
    // targetOrigin lock-in inside VK videoplayer.js.
    this.#teardownPlayer(false);

    this.#debug('load_start', {
      sourceKind: source.kind,
      hasEmbedUrl: Boolean(source.embedUrl),
      hasOwnerId: Boolean(source.ownerId),
      hasVideoId: Boolean(source.videoId),
      hasHash: Boolean(source.hash),
      startSec: source.startSec ?? null,
      pageOrigin:
        typeof window !== 'undefined' ? (window.location?.origin ?? null) : null,
      isSecureContext:
        typeof window !== 'undefined' && 'isSecureContext' in window
          ? Boolean(window.isSecureContext)
          : null,
    });

    let embedUrl: string;
    try {
      embedUrl = buildVkEmbedUrl(source);
      const parsed = new URL(embedUrl);
      this.#debug('embed_url_built', {
        embedUrl,
        embedOrigin: parsed.origin,
        hasJsApi: parsed.searchParams.get('js_api') === '1',
        hasHashInUrl: Boolean(parsed.searchParams.get('hash')?.trim()),
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Некорректная ссылка VK Видео.';
      this.#debug('embed_url_error', { message });
      this.#emit('error', { code: 'VK_INVALID_SOURCE', message });
      throw err instanceof Error ? err : new Error(message);
    }

    const iframe = document.createElement('iframe');
    iframe.setAttribute('allow', IFRAME_ALLOW_ATTR);
    iframe.setAttribute('allowfullscreen', '');
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    iframe.setAttribute('title', source.title || 'VK Видео');
    if (iframe.style) {
      iframe.style.width = '100%';
      iframe.style.height = '100%';
      iframe.style.border = '0';
    }

    const iframeLoaded = new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        iframe.removeEventListener('load', onIframeLoad);
        iframe.removeEventListener('error', onIframeError);
        this.#clearIframePendingTimer();
        this.#iframeLoadCleanup = null;
      };
      const onIframeLoad = () => {
        if (settled) return;
        settled = true;
        cleanup();
        this.#debug('iframe_load', { src: iframe.src });
        resolve();
      };
      const onIframeError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const message =
          'Не удалось загрузить iframe VK Видео. Проверьте сеть, блокировщики рекламы или доступность vkvideo.ru.';
        this.#debug('iframe_error', { src: iframe.src, message });
        reject(new Error(message));
      };
      iframe.addEventListener('load', onIframeLoad, { once: true });
      iframe.addEventListener('error', onIframeError, { once: true });
      this.#iframeLoadCleanup = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      if (this.#onDebug) {
        this.#iframePendingTimer = setTimeout(() => {
          this.#iframePendingTimer = null;
          if (!settled && !this.#destroyed && token === this.#loadToken) {
            this.#debug('iframe_load_pending', { elapsedMs: 5_000, src: iframe.src });
          }
        }, 5_000);
      }
    });

    this.#attachRawMessageSpy(token);
    iframe.src = embedUrl;
    this.#iframe = iframe;
    this.#container.appendChild(iframe);
    this.#debug('iframe_mounted', { src: embedUrl });

    let createPlayer: VkApiFactory;
    this.#debug('api_load_start');
    try {
      const apiPromise = this.#loadApi().then((factory) => {
        if (!this.#destroyed && token === this.#loadToken) {
          this.#debug('api_loaded', { customLoader: true });
        }
        return factory;
      });
      const [, factory] = await Promise.all([iframeLoaded, apiPromise]);
      createPlayer = factory;
    } catch (err) {
      if (this.#destroyed || token !== this.#loadToken) return;
      const isIframeError =
        err instanceof Error && err.message.includes('iframe VK Видео');
      this.#teardownPlayer(false);
      const message =
        err instanceof Error
          ? err.message
          : 'Не удалось загрузить VK VideoPlayer API.';
      const code = isIframeError ? 'VK_IFRAME_ERROR' : 'VK_API_LOAD_ERROR';
      if (!isIframeError) {
        this.#debug('api_load_error', { reason: 'loader_rejected', message });
      }
      this.#emit('error', { code, message });
      throw err instanceof Error ? err : new Error(message);
    }

    if (this.#destroyed || token !== this.#loadToken) return;

    let player: VkPlayerLike;
    this.#debug('player_creating');
    try {
      player = createPlayer(iframe);
    } catch (err) {
      this.#teardownPlayer(false);
      const message =
        err instanceof Error
          ? `Не удалось инициализировать плеер VK Видео: ${err.message}`
          : 'Не удалось инициализировать плеер VK Видео.';
      this.#debug('player_init_error', { message });
      this.#emit('error', { code: 'VK_INIT_ERROR', message });
      throw err instanceof Error ? err : new Error(message);
    }

    this.#player = player;
    this.#debug('player_created', { state: player.getState?.() ?? null });
    this.#subscribePlayer(player, token);
    this.#startWatchdog();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        this.#clearInitTimeout();
        this.#pendingLoadSettle = null;
        fn();
      };

      this.#pendingLoadSettle = {
        resolve: () => finish(resolve),
        reject: (err: Error) => finish(() => reject(err)),
      };

      this.#initTimer = setTimeout(() => {
        if (this.#destroyed || token !== this.#loadToken) {
          finish(resolve);
          return;
        }
        const timeoutSec = Math.max(1, Math.round(this.#initTimeoutMs / 1000));
        const message = `VK Видео не ответило за ${timeoutSec} с. Возможно, для этого ролика запрещено встраивание, отсутствует параметр hash (попробуйте вставить код <iframe> из «Поделиться → Экспортировать») или загрузка заблокирована.`;
        this.#state = 'error';
        this.#debug('init_timeout', {
          timeoutMs: this.#initTimeoutMs,
          currentState: player.getState?.() ?? this.#state,
          errorCode: player.getErrorCode?.() ?? null,
          rawMessagesSeen: this.#rawMessagesSeen,
          rawTimeupdateCount: this.#rawTimeupdateCount,
        });
        this.#emit('error', { code: 'VK_INIT_TIMEOUT', message });
        finish(() => reject(new Error(message)));
      }, this.#initTimeoutMs);
    });
  }

  play(): Promise<void> {
    if (this.#destroyed) {
      return Promise.reject(
        createDomError('AbortError', 'Плеер VK Видео уже уничтожен.'),
      );
    }
    if (!this.#player) {
      return Promise.reject(new Error('Плеер VK Видео ещё не загружен.'));
    }
    if (this.#fatalError !== null) {
      return Promise.reject(createDomError('AbortError', this.#fatalError));
    }
    if (this.#state === 'playing') {
      return Promise.resolve();
    }
    if (this.#pendingPlay) {
      return this.#pendingPlay.promise;
    }

    let resolveFn!: () => void;
    let rejectFn!: (reason: Error) => void;
    const promise = new Promise<void>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });

    const timer = setTimeout(() => {
      if (this.#pendingPlay?.promise !== promise) return;
      this.#pendingPlay = null;
      this.#debug('play_timeout', { timeoutMs: this.#playTimeoutMs, state: this.#state });
      rejectFn(
        createDomError(
          'NotAllowedError',
          'Браузер не запустил воспроизведение VK Видео. Нажмите Play вручную.',
        ),
      );
    }, this.#playTimeoutMs);

    this.#pendingPlay = {
      promise,
      resolve: () => {
        this.#debug('play_resolved', { state: this.#state, time: this.#currentTime });
        resolveFn();
      },
      reject: rejectFn,
      timer,
    };

    this.#debug('play_start', { state: this.#state, time: this.#currentTime });
    try {
      this.#player.play();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.#rejectPendingPlay(error);
    }

    return promise;
  }

  pause(): void {
    this.#rejectPendingPlay(
      createDomError('AbortError', 'Воспроизведение VK Видео приостановлено.'),
    );
    if (this.#destroyed || !this.#player) return;
    this.#player.pause();
  }

  seek(sec: number): void {
    if (this.#destroyed || !this.#player || !Number.isFinite(sec)) return;
    let clamped = Math.max(0, sec);
    if (this.#duration > 0.2) {
      clamped = Math.min(clamped, this.#duration - 0.1);
    }
    this.#seeking = true;
    this.#player.seek(clamped);
  }

  getTime(): number {
    return Number.isFinite(this.#currentTime) ? this.#currentTime : 0;
  }

  getDuration(): number {
    return Number.isFinite(this.#duration) ? this.#duration : 0;
  }

  getPlaybackState(): PlayerPlaybackState {
    let readyState = 0;
    if (this.#ready && this.#state !== 'uninited' && this.#state !== 'error') {
      if (this.#isBuffering) {
        readyState = 2;
      } else if (this.#state === 'unstarted') {
        readyState = 1;
      } else {
        readyState = 4;
      }
    }

    return {
      paused: this.#state !== 'playing',
      readyState,
      playbackRate: 1,
      seeking: this.#seeking,
    };
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#loadToken += 1;
    this.#rejectPendingPlay(
      createDomError('AbortError', 'Плеер VK Видео уничтожен.'),
    );
    this.#teardownPlayer(true);
    for (const set of Object.values(this.#listeners)) {
      set.clear();
    }
  }
}
