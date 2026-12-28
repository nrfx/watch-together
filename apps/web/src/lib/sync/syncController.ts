import {
  computeTargetPosition,
  type RoomState,
  type SyncCommand,
  type VideoSource,
} from '@watch-together/shared';
import type { PlayerAdapter, PlayerError } from '../players/types';
import { BufferingMonitor } from './bufferingMonitor';
import { ClockSync } from './clockSync';
import { decideDriftCorrection } from './driftController';
import { EchoGuard } from './echoGuard';

export type SyncTelemetry = {
  driftSec: number;
  offsetMs: number;
  minRttMs: number;
  appliedRate: number;
};

export type SyncControllerCallbacks = {
  sendCommand: (command: SyncCommand) => void;
  sendBuffering: (buffering: boolean) => void;
  sendAd: (inAd: boolean) => void;
  requestState: () => void;
  onAutoplayBlocked: (blocked: boolean) => void;
  onError: (error: PlayerError | null) => void;
  onTelemetry?: (telemetry: SyncTelemetry) => void;
};

export type SyncControllerOptions = {
  nowFn?: () => number;
  bufferingThresholdMs?: number;
  driftIntervalMs?: number;
};

function sameSource(a: VideoSource | null, b: VideoSource | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.url === b.url &&
    a.embedUrl === b.embedUrl &&
    a.videoId === b.videoId &&
    a.hash === b.hash
  );
}

export class SyncController {
  readonly #adapter: PlayerAdapter;
  readonly #clockSync: ClockSync;
  readonly #callbacks: SyncControllerCallbacks;
  readonly #echoGuard: EchoGuard;
  readonly #bufferingMonitor: BufferingMonitor;
  readonly #nowFn: () => number;
  readonly #driftIntervalMs: number;

  readonly #unsubscribers: Array<() => void> = [];
  #driftTimer: ReturnType<typeof setInterval> | null = null;

  #state: RoomState | null = null;
  #joinedPlayback = false;
  #inAd = false;
  #autoplayBlocked = false;
  #lastForcedSeekMs = 0;
  #appliedRate = 1;
  #loadedSource: VideoSource | null = null;
  #applyingPromise: Promise<void> = Promise.resolve();

  readonly #onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void this.#clockSync.syncNow().then(() => {
        this.#callbacks.requestState();
      });
    }
  };

  constructor(
    adapter: PlayerAdapter,
    clockSync: ClockSync,
    callbacks: SyncControllerCallbacks,
    options: SyncControllerOptions = {},
  ) {
    this.#adapter = adapter;
    this.#clockSync = clockSync;
    this.#callbacks = callbacks;
    this.#nowFn = options.nowFn ?? (() => Date.now());
    this.#driftIntervalMs = options.driftIntervalMs ?? 1_000;
    this.#echoGuard = new EchoGuard(this.#nowFn);
    this.#bufferingMonitor = new BufferingMonitor(
      (buffering) => this.#callbacks.sendBuffering(buffering),
      options.bufferingThresholdMs ?? 1_500,
    );

    this.#bindAdapter();
    this.#startDriftLoop();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.#onVisibilityChange);
    }
  }

  #bindAdapter(): void {
    this.#unsubscribers.push(
      this.#adapter.on('play', () => {
        this.#autoplayBlocked = false;
        this.#callbacks.onAutoplayBlocked(false);
        if (!this.#state || !this.#state.source || !this.#joinedPlayback) return;
        if (this.#echoGuard.shouldSuppress('play')) return;
        if (this.#state.playing) return;
        this.#callbacks.sendCommand({
          type: 'play',
          baseSeq: this.#state.seq,
          positionSec: this.#adapter.getTime(),
        });
      }),
      this.#adapter.on('pause', () => {
        if (!this.#state || !this.#state.source || !this.#joinedPlayback) return;
        if (this.#autoplayBlocked) return;
        if (this.#echoGuard.shouldSuppress('pause')) return;
        const shouldBePlaying =
          this.#state.playing && this.#state.waitingFor.length === 0;
        if (!shouldBePlaying) return;
        this.#callbacks.sendCommand({
          type: 'pause',
          baseSeq: this.#state.seq,
          positionSec: this.#adapter.getTime(),
        });
      }),
      this.#adapter.on('seek', (timeSec) => {
        if (!this.#state || !this.#state.source || !this.#joinedPlayback) return;
        if (this.#echoGuard.shouldSuppress('seek', timeSec)) return;
        const targetSec = computeTargetPosition(
          this.#state,
          this.#clockSync.serverNowMs(),
        );
        if (Math.abs(timeSec - targetSec) < 0.75) return;
        this.#callbacks.sendCommand({
          type: 'seek',
          baseSeq: this.#state.seq,
          positionSec: Math.max(0, timeSec),
        });
      }),
      this.#adapter.on('buffering', (isBuffering) => {
        if (!this.#joinedPlayback || !this.#state?.source || this.#inAd) {
          this.#bufferingMonitor.reset();
          return;
        }
        this.#bufferingMonitor.update(isBuffering);
      }),
      this.#adapter.on('ad', (isAd) => {
        if (this.#inAd === isAd) return;
        this.#inAd = isAd;
        if (isAd) {
          this.#bufferingMonitor.reset();
        }
        this.#callbacks.sendAd(isAd);
        if (!isAd && this.#state) {
          void this.applyRoomState(this.#state);
        }
      }),
      this.#adapter.on('ended', () => {
        if (!this.#state || !this.#state.source || !this.#state.playing) return;
        if (this.#echoGuard.shouldSuppress('pause')) return;
        this.#callbacks.sendCommand({
          type: 'pause',
          baseSeq: this.#state.seq,
          positionSec: this.#adapter.getDuration() || this.#adapter.getTime(),
        });
      }),
      this.#adapter.on('error', (error) => {
        this.#callbacks.onError(error);
      }),
    );
  }

  #startDriftLoop(): void {
    this.#driftTimer = setInterval(() => {
      this.checkDriftNow();
    }, this.#driftIntervalMs);
  }

  checkDriftNow(): void {
    if (!this.#state || !this.#state.source || !this.#joinedPlayback) return;
    if (this.#state.source.kind === 'external') return;

    const serverNow = this.#clockSync.serverNowMs();
    const targetSec = computeTargetPosition(this.#state, serverNow);
    const actualSec = this.#adapter.getTime();
    const isPlaying = this.#state.playing && this.#state.waitingFor.length === 0;
    const isBlocked = this.#inAd || this.#autoplayBlocked;

    this.#callbacks.onTelemetry?.({
      driftSec: targetSec - actualSec,
      offsetMs: this.#clockSync.getOffsetMs(),
      minRttMs: this.#clockSync.getMinRttMs(),
      appliedRate: this.#appliedRate,
    });

    const decision = decideDriftCorrection({
      sourceKind: this.#state.source.kind,
      targetSec,
      actualSec,
      nominalRate: this.#state.rate,
      lastForcedSeekMs: this.#lastForcedSeekMs,
      nowMs: this.#nowFn(),
      isPlaying,
      isBlocked,
    });

    if (decision.action === 'seek') {
      this.#lastForcedSeekMs = this.#nowFn();
      this.#echoGuard.markProgrammatic('seek', { targetSec: decision.targetSec });
      this.#echoGuard.runRemote(() => this.#adapter.seek(decision.targetSec));
    } else if (decision.action === 'rate') {
      if (this.#adapter.setRate && Math.abs(this.#appliedRate - decision.rate) > 0.005) {
        this.#appliedRate = decision.rate;
        this.#adapter.setRate(decision.rate);
      }
    } else if (decision.action === 'reset_rate') {
      if (this.#adapter.setRate && Math.abs(this.#appliedRate - decision.rate) > 0.005) {
        this.#appliedRate = decision.rate;
        this.#adapter.setRate(decision.rate);
      }
    }
  }

  async joinPlayback(): Promise<void> {
    this.#joinedPlayback = true;
    this.#autoplayBlocked = false;
    this.#callbacks.onAutoplayBlocked(false);
    if (this.#state) {
      await this.applyRoomState(this.#state);
    }
  }

  async retryPlay(): Promise<void> {
    this.#autoplayBlocked = false;
    this.#callbacks.onAutoplayBlocked(false);
    if (this.#state) {
      await this.applyRoomState(this.#state);
    }
  }

  applyRoomState(state: RoomState): Promise<void> {
    this.#state = state;
    this.#applyingPromise = this.#applyingPromise.then(() =>
      this.#applyStateInternal(state),
    );
    return this.#applyingPromise;
  }

  async #applyStateInternal(state: RoomState): Promise<void> {
    if (!state.source) {
      this.#loadedSource = null;
      this.#bufferingMonitor.reset();
      return;
    }

    const sourceChanged = !sameSource(this.#loadedSource, state.source);
    if (sourceChanged) {
      this.#loadedSource = state.source;
      this.#bufferingMonitor.reset();
      this.#callbacks.onError(null);
      this.#echoGuard.markProgrammatic('load');
      try {
        await this.#adapter.load(state.source);
      } catch (err) {
        this.#callbacks.onError({
          code: 'LOAD_ERROR',
          message:
            err instanceof Error
              ? err.message
              : 'Не удалось загрузить видео.',
        });
        return;
      }
    }

    if (state.source.kind === 'external' || this.#inAd) {
      return;
    }

    const targetSec = computeTargetPosition(state, this.#clockSync.serverNowMs());
    const currentSec = this.#adapter.getTime();

    if (sourceChanged || Math.abs(targetSec - currentSec) > 0.35) {
      this.#lastForcedSeekMs = this.#nowFn();
      this.#echoGuard.markProgrammatic('seek', { targetSec });
      this.#echoGuard.runRemote(() => this.#adapter.seek(targetSec));
    }

    if (this.#adapter.setRate && Math.abs(this.#appliedRate - state.rate) > 0.005) {
      this.#appliedRate = state.rate;
      this.#adapter.setRate(state.rate);
    }

    const shouldPlay =
      this.#joinedPlayback && state.playing && state.waitingFor.length === 0;

    if (shouldPlay) {
      this.#echoGuard.markProgrammatic('play');
      try {
        await this.#echoGuard.runRemote(() => this.#adapter.play());
        this.#autoplayBlocked = false;
        this.#callbacks.onAutoplayBlocked(false);
      } catch {
        this.#autoplayBlocked = true;
        this.#callbacks.onAutoplayBlocked(true);
      }
    } else {
      this.#echoGuard.markProgrammatic('pause');
      this.#echoGuard.runRemote(() => this.#adapter.pause());
    }
  }

  userPlay(): void {
    if (!this.#state?.source) return;
    this.#callbacks.sendCommand({
      type: 'play',
      baseSeq: this.#state.seq,
      positionSec: this.#adapter.getTime(),
    });
  }

  userPause(): void {
    if (!this.#state?.source) return;
    this.#callbacks.sendCommand({
      type: 'pause',
      baseSeq: this.#state.seq,
      positionSec: this.#adapter.getTime(),
    });
  }

  userSeek(positionSec: number): void {
    if (!this.#state?.source) return;
    const duration = this.#adapter.getDuration();
    const clamped =
      duration > 0
        ? Math.min(Math.max(0, positionSec), duration)
        : Math.max(0, positionSec);
    this.#callbacks.sendCommand({
      type: 'seek',
      baseSeq: this.#state.seq,
      positionSec: clamped,
    });
  }

  userLoad(source: VideoSource): void {
    if (!this.#state) return;
    this.#callbacks.sendCommand({
      type: 'load',
      baseSeq: this.#state.seq,
      source,
    });
  }

  getState(): RoomState | null {
    return this.#state;
  }

  isJoinedPlayback(): boolean {
    return this.#joinedPlayback;
  }

  destroy(): void {
    if (this.#driftTimer !== null) {
      clearInterval(this.#driftTimer);
      this.#driftTimer = null;
    }
    this.#bufferingMonitor.reset();
    this.#echoGuard.reset();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.#onVisibilityChange);
    }
    for (const unsub of this.#unsubscribers) {
      unsub();
    }
    this.#unsubscribers.length = 0;
  }
}
