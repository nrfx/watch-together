import type { VideoSource } from '@watch-together/shared';

export type PlayerError = {
  code: string;
  message: string;
};

export type PlayerEventMap = {
  ready: () => void;
  play: () => void;
  pause: () => void;
  seek: (timeSec: number) => void;
  buffering: (isBuffering: boolean) => void;
  ad: (isAd: boolean) => void;
  ended: () => void;
  error: (error: PlayerError) => void;
};

export type PlayerEventName = keyof PlayerEventMap;

export type PlayerPlaybackState = {
  paused: boolean;
  readyState: number;
  playbackRate: number;
  seeking?: boolean;
};

export type PlayerDebugEvent = {
  adapter: 'html5' | 'youtube' | 'vk' | 'rutube';
  stage: string;
  details?: Record<string, unknown>;
};

export type PlayerDebugLogger = (event: PlayerDebugEvent) => void;

export interface PlayerAdapter {
  load(source: VideoSource): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  seek(sec: number): void;
  getTime(): number;
  getDuration(): number;
  setRate?(rate: number): void;
  getPlaybackState?(): PlayerPlaybackState;
  on<K extends PlayerEventName>(event: K, cb: PlayerEventMap[K]): () => void;
  destroy(): void;
}
