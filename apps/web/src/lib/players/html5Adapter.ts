import type { VideoSource } from '@watch-together/shared';
import type HlsType from 'hls.js';
import type { PlayerAdapter, PlayerEventMap, PlayerEventName } from './types';

type ListenerStore = {
  [K in PlayerEventName]: Set<PlayerEventMap[K]>;
};

const MEDIA_ERROR_RECOVERY_COOLDOWN_MS = 5_000;

export class Html5PlayerAdapter implements PlayerAdapter {
  readonly #video: HTMLVideoElement;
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

  #hls: HlsType | null = null;
  #pendingSeekSec: number | null = null;
  #lastMediaRecoveryMs = 0;
  #loadToken = 0;
  #destroyed = false;

  readonly #onLoadedMetadata = (): void => {
    if (this.#pendingSeekSec !== null) {
      const target = this.#clampSeek(this.#pendingSeekSec);
      this.#pendingSeekSec = null;
      this.#video.currentTime = target;
    }
    this.#emit('ready');
  };

  readonly #onPlay = (): void => {
    this.#emit('play');
  };

  readonly #onPlaying = (): void => {
    this.#emit('buffering', false);
  };

  readonly #onPause = (): void => {
    // HTMLVideoElement emits pause right before seeking or ending; ignore those transients.
    if (this.#video.seeking || this.#video.ended) return;
    this.#emit('pause');
  };

  readonly #onSeeked = (): void => {
    this.#emit('seek', this.#video.currentTime);
  };

  readonly #onWaiting = (): void => {
    this.#emit('buffering', true);
  };

  readonly #onStalled = (): void => {
    if (this.#video.readyState >= 3) return;
    this.#emit('buffering', true);
  };

  readonly #onCanPlay = (): void => {
    this.#emit('buffering', false);
  };

  readonly #onEnded = (): void => {
    this.#emit('buffering', false);
    this.#emit('ended');
  };

  readonly #onError = (): void => {
    const code = this.#video.error?.code;
    const message =
      code === 4
        ? 'Формат видео не поддерживается браузером или ссылка недоступна.'
        : code === 2
          ? 'Ошибка сети при загрузке видео.'
          : 'Не удалось воспроизвести видео.';
    this.#emit('error', { code: `MEDIA_${code ?? 'UNKNOWN'}`, message });
  };

  constructor(video: HTMLVideoElement) {
    this.#video = video;
    this.#video.playsInline = true;
    this.#video.preload = 'auto';

    this.#video.addEventListener('loadedmetadata', this.#onLoadedMetadata);
    this.#video.addEventListener('play', this.#onPlay);
    this.#video.addEventListener('playing', this.#onPlaying);
    this.#video.addEventListener('pause', this.#onPause);
    this.#video.addEventListener('seeked', this.#onSeeked);
    this.#video.addEventListener('waiting', this.#onWaiting);
    this.#video.addEventListener('stalled', this.#onStalled);
    this.#video.addEventListener('canplay', this.#onCanPlay);
    this.#video.addEventListener('canplaythrough', this.#onCanPlay);
    this.#video.addEventListener('ended', this.#onEnded);
    this.#video.addEventListener('error', this.#onError);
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

  #destroyHls(): void {
    if (this.#hls) {
      this.#hls.destroy();
      this.#hls = null;
    }
  }

  #clampSeek(sec: number): number {
    const safe = Math.max(0, sec);
    const dur = this.#video.duration;
    if (Number.isFinite(dur) && dur > 0) {
      return Math.min(safe, Math.max(0, dur - 0.1));
    }
    return safe;
  }

  async load(source: VideoSource): Promise<void> {
    if (this.#destroyed) return;
    const token = ++this.#loadToken;
    this.#destroyHls();
    this.#pendingSeekSec = source.startSec ?? null;

    if (source.kind === 'hls') {
      const { default: Hls } = await import('hls.js');
      if (this.#destroyed || token !== this.#loadToken) return;

      if (Hls.isSupported()) {
        const hls = new Hls({ preferManagedMediaSource: true });
        this.#hls = hls;

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal || this.#destroyed || token !== this.#loadToken) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            const now = Date.now();
            if (now - this.#lastMediaRecoveryMs >= MEDIA_ERROR_RECOVERY_COOLDOWN_MS) {
              this.#lastMediaRecoveryMs = now;
              hls.recoverMediaError();
              return;
            }
          }
          this.#emit('error', {
            code: `HLS_${data.type}`,
            message:
              data.type === Hls.ErrorTypes.NETWORK_ERROR
                ? 'Не удалось загрузить поток HLS. Проверьте ссылку и соединение.'
                : 'Ошибка воспроизведения HLS-потока.',
          });
        });

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            this.#video.removeEventListener('loadedmetadata', onMeta);
            this.#video.removeEventListener('error', onErr);
            resolve();
          };
          const fail = () => {
            if (settled) return;
            settled = true;
            this.#video.removeEventListener('loadedmetadata', onMeta);
            this.#video.removeEventListener('error', onErr);
            reject(new Error('Не удалось загрузить HLS-поток.'));
          };
          const onMeta = () => finish();
          const onErr = () => fail();

          this.#video.addEventListener('loadedmetadata', onMeta, { once: true });
          this.#video.addEventListener('error', onErr, { once: true });
          hls.loadSource(source.url);
          hls.attachMedia(this.#video);
        });
        return;
      }

      if (this.#video.canPlayType('application/vnd.apple.mpegurl')) {
        this.#video.src = source.url;
        this.#video.load();
        return;
      }

      const err = {
        code: 'HLS_UNSUPPORTED',
        message: 'Этот браузер не поддерживает воспроизведение HLS (.m3u8).',
      };
      this.#emit('error', err);
      throw new Error(err.message);
    }

    await new Promise<void>((resolve, reject) => {
      if (this.#destroyed || token !== this.#loadToken) {
        resolve();
        return;
      }

      let settled = false;
      const cleanup = () => {
        this.#video.removeEventListener('loadedmetadata', onMeta);
        this.#video.removeEventListener('error', onErr);
      };
      const onMeta = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onErr = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Не удалось загрузить видео по указанной ссылке.'));
      };

      this.#video.addEventListener('loadedmetadata', onMeta, { once: true });
      this.#video.addEventListener('error', onErr, { once: true });
      this.#video.src = source.url;
      this.#video.load();
    });
  }

  async play(): Promise<void> {
    await this.#video.play();
  }

  pause(): void {
    this.#video.pause();
  }

  seek(sec: number): void {
    if (this.#video.readyState >= 1) {
      this.#video.currentTime = this.#clampSeek(sec);
    } else {
      this.#pendingSeekSec = Math.max(0, sec);
    }
  }

  getTime(): number {
    return Number.isFinite(this.#video.currentTime) ? this.#video.currentTime : 0;
  }

  getDuration(): number {
    return Number.isFinite(this.#video.duration) ? this.#video.duration : 0;
  }

  setRate(rate: number): void {
    if (Number.isFinite(rate) && rate > 0) {
      this.#video.playbackRate = rate;
    }
  }

  getPlaybackState(): {
    paused: boolean;
    readyState: number;
    playbackRate: number;
    seeking: boolean;
  } {
    return {
      paused: this.#video.paused,
      readyState: this.#video.readyState,
      playbackRate: this.#video.playbackRate,
      seeking: this.#video.seeking,
    };
  }

  destroy(): void {
    this.#destroyed = true;
    this.#loadToken += 1;
    this.#destroyHls();

    this.#video.removeEventListener('loadedmetadata', this.#onLoadedMetadata);
    this.#video.removeEventListener('play', this.#onPlay);
    this.#video.removeEventListener('playing', this.#onPlaying);
    this.#video.removeEventListener('pause', this.#onPause);
    this.#video.removeEventListener('seeked', this.#onSeeked);
    this.#video.removeEventListener('waiting', this.#onWaiting);
    this.#video.removeEventListener('stalled', this.#onStalled);
    this.#video.removeEventListener('canplay', this.#onCanPlay);
    this.#video.removeEventListener('canplaythrough', this.#onCanPlay);
    this.#video.removeEventListener('ended', this.#onEnded);
    this.#video.removeEventListener('error', this.#onError);

    this.#video.removeAttribute('src');
    this.#video.load();
    for (const set of Object.values(this.#listeners)) {
      set.clear();
    }
  }
}
