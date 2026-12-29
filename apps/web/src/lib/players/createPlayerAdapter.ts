import type { VideoSource, VideoSourceKind } from '@watch-together/shared';
import type {
  PlayerAdapter,
  PlayerDebugLogger,
  PlayerEventMap,
  PlayerEventName,
  PlayerPlaybackState,
} from './types';

export type AdapterFamily = 'html5' | 'youtube' | 'vk' | 'rutube';

export type LazyPlayerTargets = {
  getVideoElement: () => HTMLVideoElement | null;
  getEmbedContainer: () => HTMLElement | null;
  onDebug?: PlayerDebugLogger;
};

export type LazyPlayerLoaders = {
  html5: (video: HTMLVideoElement) => Promise<PlayerAdapter>;
  youtube: (container: HTMLElement) => Promise<PlayerAdapter>;
  vk: (container: HTMLElement, onDebug?: PlayerDebugLogger) => Promise<PlayerAdapter>;
  rutube: (container: HTMLElement) => Promise<PlayerAdapter>;
};

const defaultLoaders: LazyPlayerLoaders = {
  async html5(video) {
    const { Html5PlayerAdapter } = await import('./html5Adapter');
    return new Html5PlayerAdapter(video);
  },
  async youtube(container) {
    const { YouTubePlayerAdapter } = await import('./youtubeAdapter');
    return new YouTubePlayerAdapter(container);
  },
  async vk(container, onDebug) {
    const { VkPlayerAdapter } = await import('./vkAdapter');
    return new VkPlayerAdapter(container, onDebug ? { onDebug } : undefined);
  },
  async rutube(container) {
    const { RutubePlayerAdapter } = await import('./rutubeAdapter');
    return new RutubePlayerAdapter(container);
  },
};

export function resolveAdapterFamily(kind: VideoSourceKind): AdapterFamily | null {
  switch (kind) {
    case 'html5':
    case 'hls':
      return 'html5';
    case 'youtube':
      return 'youtube';
    case 'vk':
      return 'vk';
    case 'rutube':
      return 'rutube';
    case 'external':
      return null;
  }
}

export function createLazyPlayerAdapter(
  targets: LazyPlayerTargets,
  loaders: LazyPlayerLoaders = defaultLoaders,
): PlayerAdapter {
  let activeFamily: AdapterFamily | null = null;
  let activeAdapter: PlayerAdapter | null = null;
  let activeUnsubs: Array<() => void> = [];
  let loadToken = 0;
  let destroyed = false;

  const listeners: { [K in PlayerEventName]: Set<PlayerEventMap[K]> } = {
    ready: new Set(),
    play: new Set(),
    pause: new Set(),
    seek: new Set(),
    buffering: new Set(),
    ad: new Set(),
    ended: new Set(),
    error: new Set(),
  };

  function emit<K extends PlayerEventName>(
    event: K,
    ...args: Parameters<PlayerEventMap[K]>
  ): void {
    for (const cb of listeners[event]) {
      (cb as (...a: Parameters<PlayerEventMap[K]>) => void)(...args);
    }
  }

  function unbindActive(): void {
    for (const unsub of activeUnsubs) {
      unsub();
    }
    activeUnsubs = [];
  }

  function destroyActive(): void {
    unbindActive();
    if (activeAdapter) {
      activeAdapter.destroy();
      activeAdapter = null;
    }
    activeFamily = null;
  }

  function bindAdapterEvents(adapter: PlayerAdapter): void {
    unbindActive();
    activeUnsubs = [
      adapter.on('ready', () => emit('ready')),
      adapter.on('play', () => emit('play')),
      adapter.on('pause', () => emit('pause')),
      adapter.on('seek', (timeSec) => emit('seek', timeSec)),
      adapter.on('buffering', (isBuffering) => emit('buffering', isBuffering)),
      adapter.on('ad', (isAd) => emit('ad', isAd)),
      adapter.on('ended', () => emit('ended')),
      adapter.on('error', (error) => emit('error', error)),
    ];
  }

  async function instantiate(family: AdapterFamily): Promise<PlayerAdapter> {
    if (family === 'html5') {
      const video = targets.getVideoElement();
      if (!video) {
        throw new Error('Элемент <video> недоступен.');
      }
      return loaders.html5(video);
    }

    const container = targets.getEmbedContainer();
    if (!container) {
      throw new Error('Контейнер для встроенного плеера недоступен.');
    }
    if (family === 'vk') {
      return loaders.vk(container, targets.onDebug);
    }
    return loaders[family](container);
  }

  return {
    async load(source: VideoSource): Promise<void> {
      if (destroyed) return;
      const token = ++loadToken;
      const family = resolveAdapterFamily(source.kind);

      if (family === null) {
        destroyActive();
        return;
      }

      if (activeFamily !== family || !activeAdapter) {
        destroyActive();
        const created = await instantiate(family);
        if (destroyed || token !== loadToken) {
          created.destroy();
          return;
        }
        activeFamily = family;
        activeAdapter = created;
        bindAdapterEvents(created);
      }

      await activeAdapter.load(source);
    },

    play(): Promise<void> {
      if (!activeAdapter) {
        return Promise.reject(new Error('Плеер ещё не загружен.'));
      }
      return activeAdapter.play();
    },

    pause(): void {
      activeAdapter?.pause();
    },

    seek(sec: number): void {
      activeAdapter?.seek(sec);
    },

    getTime(): number {
      return activeAdapter ? activeAdapter.getTime() : 0;
    },

    getDuration(): number {
      return activeAdapter ? activeAdapter.getDuration() : 0;
    },

    setRate(rate: number): void {
      activeAdapter?.setRate?.(rate);
    },

    getPlaybackState(): PlayerPlaybackState {
      if (activeAdapter?.getPlaybackState) {
        return activeAdapter.getPlaybackState();
      }
      return {
        paused: true,
        readyState: 0,
        playbackRate: 1,
        seeking: false,
      };
    },

    on<K extends PlayerEventName>(event: K, cb: PlayerEventMap[K]): () => void {
      listeners[event].add(cb);
      return () => {
        listeners[event].delete(cb);
      };
    },

    destroy(): void {
      destroyed = true;
      loadToken += 1;
      destroyActive();
      for (const set of Object.values(listeners)) {
        set.clear();
      }
    },
  };
}
