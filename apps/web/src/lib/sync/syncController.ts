import {
  computeTargetPosition,
  type RoomState,
  type SyncCommand,
  type VideoSource,
} from '@watch-together/shared';
import type { PlayerAdapter, PlayerError } from '../players/types';
import { BufferingMonitor } from './bufferingMonitor';
import { ClockSync } from './clockSync';
import {
  DriftController,
  INITIAL_CORRECTION_DRIFT_SEC,
  LEAD_MEASURE_DELAY_MS,
} from './driftController';
import { EchoGuard } from './echoGuard';
import { LeadEstimator, MAX_LEAD_SEC } from './leadEstimator';

export type SyncTelemetry = {
  driftSec: number;
  offsetMs: number;
  minRttMs: number;
  appliedRate: number;
  leadSec: number;
  leadMeasured: boolean;
  leadSamplesCount: number;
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

type PendingLeadCheck = {
  dueAtMs: number;
  appliedLeadSec: number;
  allowOneShotCorrection: boolean;
  gen: number;
};

function sameSource(a: VideoSource | null, b: VideoSource | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.url === b.url &&
    a.embedUrl === b.embedUrl &&
    a.ownerId === b.ownerId &&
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
  readonly #driftController: DriftController;
  readonly #leadEstimator: LeadEstimator;
  readonly #nowFn: () => number;
  readonly #driftIntervalMs: number;

  readonly #unsubscribers: Array<() => void> = [];
  #driftTimer: ReturnType<typeof setInterval> | null = null;
  #leadCheckTimer: ReturnType<typeof setTimeout> | null = null;
  #pendingLeadCheck: PendingLeadCheck | null = null;

  #state: RoomState | null = null;
  #joinedPlayback = false;
  #inAd = false;
  #autoplayBlocked = false;
  #appliedRate = 1;
  #wasShouldPlay = false;
  #loadedSource: VideoSource | null = null;
  #loadingSource: VideoSource | null = null;
  #loadPromise: Promise<void> | null = null;
  #applyGen = 0;
  #destroyed = false;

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
    this.#driftController = new DriftController();
    this.#leadEstimator = new LeadEstimator();

    this.#bindAdapter();
    this.#startDriftLoop();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.#onVisibilityChange);
    }
  }

  #bindAdapter(): void {
    this.#unsubscribers.push(
      this.#adapter.on('play', () => {
        const wasAutoplayBlocked = this.#autoplayBlocked;
        this.#autoplayBlocked = false;
        this.#callbacks.onAutoplayBlocked(false);
        if (!this.#state || !this.#state.source || !this.#joinedPlayback) return;
        if (wasAutoplayBlocked && this.#state.playing) {
          void this.applyRoomState(this.#state);
          return;
        }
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

  #cancelPendingLeadCheck(): void {
    this.#pendingLeadCheck = null;
    if (this.#leadCheckTimer !== null) {
      clearTimeout(this.#leadCheckTimer);
      this.#leadCheckTimer = null;
    }
  }

  #scheduleLeadCheck(
    appliedLeadSec: number,
    allowOneShotCorrection: boolean,
    gen: number,
  ): void {
    this.#cancelPendingLeadCheck();
    const dueAtMs = this.#nowFn() + LEAD_MEASURE_DELAY_MS;
    this.#pendingLeadCheck = {
      dueAtMs,
      appliedLeadSec,
      allowOneShotCorrection,
      gen,
    };
    this.#leadCheckTimer = setTimeout(() => {
      this.#leadCheckTimer = null;
      if (!this.#destroyed) {
        this.checkDriftNow();
      }
    }, LEAD_MEASURE_DELAY_MS);
  }

  #clampSeekTarget(sec: number): number {
    const safe = Math.max(0, sec);
    const duration = this.#adapter.getDuration();
    if (Number.isFinite(duration) && duration > 0.2) {
      return Math.min(safe, Math.max(0, duration - 0.1));
    }
    return safe;
  }

  #emitTelemetry(driftSec: number): void {
    this.#callbacks.onTelemetry?.({
      driftSec,
      offsetMs: this.#clockSync.getOffsetMs(),
      minRttMs: this.#clockSync.getMinRttMs(),
      appliedRate: this.#appliedRate,
      leadSec: this.#leadEstimator.getLeadSec(),
      leadMeasured: this.#leadEstimator.hasSamples(),
      leadSamplesCount: this.#leadEstimator.getSampleCount(),
    });
  }

  checkDriftNow(): void {
    if (!this.#state || !this.#state.source || !this.#joinedPlayback) return;
    if (this.#state.source.kind === 'external') return;

    const nowMs = this.#nowFn();
    const serverNow = this.#clockSync.serverNowMs();
    const targetSec = computeTargetPosition(this.#state, serverNow);
    const actualSec = this.#adapter.getTime();
    const driftSec = targetSec - actualSec;
    const isPlaying = this.#state.playing && this.#state.waitingFor.length === 0;
    const isBlocked = this.#inAd || this.#autoplayBlocked;

    const currentPlaybackState = this.#adapter.getPlaybackState?.();
    if (currentPlaybackState?.seeking === false) {
      this.#echoGuard.clearStaleSeeks(actualSec);
    }

    const pending = this.#pendingLeadCheck;
    if (pending && nowMs >= pending.dueAtMs) {
      this.#cancelPendingLeadCheck();
      if (isPlaying && !isBlocked && pending.gen === this.#applyGen) {
        const pb = this.#adapter.getPlaybackState?.();
        const duration = this.#adapter.getDuration();
        const nearEnd = duration > 0 && targetSec >= duration - 0.5;
        const validState = (!pb || (!pb.paused && pb.readyState >= 2)) && !nearEnd;

        if (validState && Math.abs(driftSec) <= 2.5) {
          this.#leadEstimator.record(pending.appliedLeadSec + driftSec);
        }

        if (
          validState &&
          pending.allowOneShotCorrection &&
          Math.abs(driftSec) > INITIAL_CORRECTION_DRIFT_SEC
        ) {
          const correctionOffset =
            driftSec > 0 ? Math.min(driftSec, MAX_LEAD_SEC) : 0;
          const seekTarget = this.#clampSeekTarget(targetSec + correctionOffset);
          this.#driftController.markAction(nowMs, { countAsSeek: true });
          this.#echoGuard.markProgrammatic('seek', { targetSec: seekTarget });
          this.#echoGuard.runRemote(() => this.#adapter.seek(seekTarget));
          this.#scheduleLeadCheck(seekTarget - targetSec, false, this.#applyGen);
          this.#emitTelemetry(driftSec);
          return;
        }
      }
    }

    this.#emitTelemetry(driftSec);

    const decision = this.#driftController.evaluate({
      sourceKind: this.#state.source.kind,
      targetSec,
      actualSec,
      leadSec: this.#leadEstimator.getLeadSec(),
      nowMs,
      isPlaying,
      isBlocked,
    });

    if (decision.action === 'seek') {
      const seekTarget = this.#clampSeekTarget(decision.targetSec);
      this.#echoGuard.markProgrammatic('seek', { targetSec: seekTarget });
      this.#echoGuard.runRemote(() => this.#adapter.seek(seekTarget));
      this.#scheduleLeadCheck(seekTarget - targetSec, false, this.#applyGen);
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

  #shouldPlayState(state: RoomState | null): boolean {
    return Boolean(
      state &&
        state.source &&
        state.source.kind !== 'external' &&
        this.#joinedPlayback &&
        !this.#inAd &&
        state.playing &&
        state.waitingFor.length === 0,
    );
  }

  applyRoomState(state: RoomState): Promise<void> {
    this.#state = state;
    const gen = ++this.#applyGen;
    return this.#applyLatest(gen);
  }

  async #applyLatest(gen: number): Promise<void> {
    if (this.#destroyed || gen !== this.#applyGen) return;

    const state = this.#state;
    if (!state || !state.source) {
      this.#loadedSource = null;
      this.#loadingSource = null;
      this.#loadPromise = null;
      this.#wasShouldPlay = false;
      this.#appliedRate = 1;
      this.#cancelPendingLeadCheck();
      this.#driftController.reset();
      this.#bufferingMonitor.reset();
      return;
    }

    let sourceJustLoaded = false;
    if (!sameSource(this.#loadedSource, state.source)) {
      if (!sameSource(this.#loadingSource, state.source)) {
        const sourceToLoad = state.source;
        this.#loadingSource = sourceToLoad;
        this.#wasShouldPlay = false;
        this.#cancelPendingLeadCheck();
        this.#driftController.reset();
        this.#bufferingMonitor.reset();
        if (this.#autoplayBlocked) {
          this.#autoplayBlocked = false;
          this.#callbacks.onAutoplayBlocked(false);
        }
        if (this.#inAd) {
          this.#inAd = false;
          this.#callbacks.sendAd(false);
        }
        this.#callbacks.onError(null);
        this.#echoGuard.markProgrammatic('load');
        const loadPromise = this.#adapter.load(sourceToLoad);
        this.#loadPromise = loadPromise;
        try {
          await loadPromise;
        } catch (err) {
          if (sameSource(this.#loadingSource, sourceToLoad)) {
            this.#loadingSource = null;
            this.#loadPromise = null;
          }
          if (!this.#destroyed && gen === this.#applyGen) {
            this.#callbacks.onError({
              code: 'LOAD_ERROR',
              message:
                err instanceof Error
                  ? err.message
                  : 'Не удалось загрузить видео.',
            });
          }
          return;
        }
        if (this.#destroyed) return;
        if (sameSource(this.#loadingSource, sourceToLoad)) {
          const prevKind = this.#loadedSource?.kind;
          if (prevKind && prevKind !== sourceToLoad.kind) {
            this.#leadEstimator.reset();
          }
          this.#loadedSource = sourceToLoad;
          this.#loadingSource = null;
          this.#loadPromise = null;
          this.#appliedRate = 1;
          sourceJustLoaded = true;
        }
      } else if (this.#loadPromise) {
        try {
          await this.#loadPromise;
        } catch {
          return;
        }
      }

      if (this.#destroyed || gen !== this.#applyGen) return;
      const latestAfterLoad = this.#state;
      if (
        !latestAfterLoad ||
        !latestAfterLoad.source ||
        !sameSource(this.#loadedSource, latestAfterLoad.source)
      ) {
        return;
      }
    }

    const latest = this.#state;
    if (!latest || !latest.source || latest.source.kind === 'external' || this.#inAd) {
      return;
    }

    const nowMs = this.#nowFn();
    const targetSec = computeTargetPosition(latest, this.#clockSync.serverNowMs());
    const currentSec = this.#adapter.getTime();

    if (this.#adapter.setRate && Math.abs(this.#appliedRate - latest.rate) > 0.005) {
      this.#appliedRate = latest.rate;
      this.#adapter.setRate(latest.rate);
    }

    const shouldPlay = this.#shouldPlayState(latest);
    if (shouldPlay) {
      const leadSec = this.#leadEstimator.getLeadSec();
      const desiredSec = this.#clampSeekTarget(targetSec + leadSec);
      const isPlayStart = !this.#wasShouldPlay;
      const isBigJump = Math.abs(targetSec - currentSec) > 0.35;
      const shouldSeek =
        (sourceJustLoaded && Math.abs(desiredSec - currentSec) >= 0.01) ||
        isBigJump ||
        (isPlayStart &&
          this.#leadEstimator.hasSamples() &&
          Math.abs(desiredSec - currentSec) > 0.05);

      if (shouldSeek) {
        this.#echoGuard.markProgrammatic('seek', { targetSec: desiredSec });
        this.#echoGuard.runRemote(() => this.#adapter.seek(desiredSec));
      }

      if (shouldSeek || isPlayStart) {
        const appliedLeadSec = shouldSeek
          ? desiredSec - targetSec
          : currentSec - targetSec;
        this.#driftController.markAction(nowMs);
        this.#scheduleLeadCheck(
          appliedLeadSec,
          !this.#leadEstimator.hasSamples(),
          gen,
        );
      }

      this.#wasShouldPlay = true;
      this.#echoGuard.markProgrammatic('play');
      const playPromise = this.#echoGuard.runRemote(() => this.#adapter.play());
      void playPromise.then(
        () => {
          if (this.#destroyed) return;
          if (!this.#shouldPlayState(this.#state)) {
            this.#wasShouldPlay = false;
            this.#cancelPendingLeadCheck();
            this.#echoGuard.markProgrammatic('pause');
            this.#echoGuard.runRemote(() => this.#adapter.pause());
            return;
          }
          if (gen === this.#applyGen) {
            this.#autoplayBlocked = false;
            this.#callbacks.onAutoplayBlocked(false);
          }
        },
        (err: unknown) => {
          if (this.#destroyed) return;
          if (gen !== this.#applyGen || !this.#shouldPlayState(this.#state)) {
            return;
          }
          if (err instanceof Error && err.name === 'AbortError') {
            return;
          }
          this.#wasShouldPlay = false;
          this.#cancelPendingLeadCheck();
          this.#autoplayBlocked = true;
          this.#callbacks.onAutoplayBlocked(true);
        },
      );
    } else {
      this.#wasShouldPlay = false;
      this.#cancelPendingLeadCheck();
      this.#driftController.clearSustained();
      const pausedTarget = this.#clampSeekTarget(targetSec);
      if (
        (sourceJustLoaded && Math.abs(pausedTarget - currentSec) >= 0.01) ||
        Math.abs(targetSec - currentSec) > 0.35
      ) {
        this.#echoGuard.markProgrammatic('seek', { targetSec: pausedTarget });
        this.#echoGuard.runRemote(() => this.#adapter.seek(pausedTarget));
      }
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

  getLeadSec(): number {
    return this.#leadEstimator.getLeadSec();
  }

  isJoinedPlayback(): boolean {
    return this.#joinedPlayback;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#applyGen += 1;
    if (this.#driftTimer !== null) {
      clearInterval(this.#driftTimer);
      this.#driftTimer = null;
    }
    this.#cancelPendingLeadCheck();
    this.#driftController.reset();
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
