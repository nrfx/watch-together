import {
  computeTargetPosition,
  type RoomJoinAck,
  type RoomState,
  type RoomStateEventPayload,
  type SyncCommand,
  type SyncCommandAck,
} from '@watch-together/shared';
import type { PlayerAdapter, PlayerDebugEvent } from '../players/types';
import type { ClockSync } from '../sync/clockSync';
import type { SyncTelemetry } from '../sync/syncController';
import { EffectiveRateEstimator } from './effectiveRate';
import { RingBuffer } from './ringBuffer';

export function isDebugModeEnabled(search?: string): boolean {
  const raw =
    search !== undefined
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';
  return new URLSearchParams(raw).get('debug') === '1';
}

export type DiagnosticMilestone = {
  dateNowMs: number;
  perfNowMs: number;
  serverNowMs: number | null;
  offsetMs: number | null;
  minRttMs: number | null;
  details?: Record<string, unknown>;
};

export type DiagnosticMilestones = {
  sessionStarted: DiagnosticMilestone | null;
  firstSocketConnect: DiagnosticMilestone | null;
  firstRoomJoinAck: DiagnosticMilestone | null;
  firstClockSyncCompleted: DiagnosticMilestone | null;
  firstRoomStateReceived: DiagnosticMilestone | null;
  firstRoomStateWithSource: DiagnosticMilestone | null;
  controllerCreated: DiagnosticMilestone | null;
  joinedPlaybackClicked: DiagnosticMilestone | null;
  firstPlayCommandApplied: DiagnosticMilestone | null;
  firstPlayingEvent: DiagnosticMilestone | null;
  firstVideoAdvance: DiagnosticMilestone | null;
};

export type DiagnosticSnapshot = {
  targetSec: number | null;
  actualSec: number | null;
  driftSec: number | null;
  leadSec: number | null;
  leadSamplesCount: number;
  requestedRate: number;
  videoPlaybackRate: number | null;
  videoDefaultPlaybackRate: number | null;
  effectiveRateEstimate: number | null;
  readyState: number | null;
  networkState: number | null;
  paused: boolean | null;
  seeking: boolean | null;
  buffering: boolean;
  reportedBuffering: boolean;
  visibilityState: string;
};

export type DiagnosticSample = DiagnosticSnapshot & {
  dateNowMs: number;
  perfNowMs: number;
  serverNowMs: number | null;
  offsetMs: number | null;
  minRttMs: number | null;
  currentRttMs: number | null;
  currentRttPerfMs: number | null;
  seq: number | null;
  roomPlaying: boolean | null;
  roomWaitingForCount: number | null;
};

export type DiagnosticEvent = {
  dateNowMs: number;
  perfNowMs: number;
  serverNowMs: number | null;
  offsetMs: number | null;
  type: string;
  snapshot: DiagnosticSnapshot;
  data?: Record<string, unknown>;
};

export type DiagnosticPingSample = {
  clientSentMs: number;
  serverMs: number;
  rttDateMs: number;
  rttPerfMs: number;
  sampleOffsetMs: number;
};

export type SyncDiagnosticsLiveSnapshot = {
  lastSample: DiagnosticSample | null;
  samplesCount: number;
  samplesDropped: number;
  eventsCount: number;
  eventsDropped: number;
  milestones: DiagnosticMilestones;
  recentEvents: DiagnosticEvent[];
};

export type SyncDiagnosticsExport = {
  schemaVersion: 1;
  exportedAtIso: string;
  exportedAtDateMs: number;
  exportedAtPerfMs: number;
  session: {
    roomId: string;
    clientId: string;
    clientName: string;
    url: string;
    userAgent: string;
    platform: string;
    timeOriginMs: number | null;
    sampleIntervalMs: number;
    effectiveRateWindowMs: {
      min: number;
      max: number;
    };
    samplesCapacity: number;
    eventsCapacity: number;
    samplesTotalPushed: number;
    samplesDropped: number;
    eventsTotalPushed: number;
    eventsDropped: number;
  };
  milestones: DiagnosticMilestones;
  samples: DiagnosticSample[];
  events: DiagnosticEvent[];
};

export type SyncDiagnosticsOptions = {
  roomId: string;
  clientId: string;
  clientName: string;
  url?: string;
  userAgent?: string;
  platform?: string;
  sampleIntervalMs?: number;
  samplesCapacity?: number;
  eventsCapacity?: number;
  effectiveRateMinWindowMs?: number;
  effectiveRateMaxWindowMs?: number;
  dateNowFn?: () => number;
  perfNowFn?: () => number;
  timeOriginMs?: number | null;
  getVisibilityState?: () => string;
  onUpdate?: () => void;
};

const MEDIA_EVENTS = [
  'play',
  'playing',
  'pause',
  'waiting',
  'stalled',
  'ratechange',
  'seeked',
  'loadedmetadata',
  'canplay',
  'ended',
  'error',
] as const;

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

function formatError(err: unknown): { name?: string; message: string } {
  if (err instanceof Error) {
    return { name: err.name, message: err.message };
  }
  return { message: String(err) };
}

export class SyncDiagnostics {
  readonly #meta: SyncDiagnosticsExport['session'];
  readonly #dateNowFn: () => number;
  readonly #perfNowFn: () => number;
  readonly #getVisibilityState: () => string;
  readonly #onUpdate?: () => void;
  readonly #samples: RingBuffer<DiagnosticSample>;
  readonly #events: RingBuffer<DiagnosticEvent>;
  readonly #effectiveRateEstimator: EffectiveRateEstimator;

  #sampleTimer: ReturnType<typeof setInterval> | null = null;
  #clockSync: ClockSync | null = null;
  #video: HTMLVideoElement | null = null;
  #adapter: PlayerAdapter | null = null;
  #roomState: RoomState | null = null;
  #videoCleanups: Array<() => void> = [];
  #adapterUnsubs: Array<() => void> = [];
  #destroyed = false;

  #requestedRate = 1;
  #leadSec: number | null = null;
  #leadSamplesCount = 0;
  #currentRttMs: number | null = null;
  #currentRttPerfMs: number | null = null;
  #buffering = false;
  #reportedBuffering = false;

  #awaitingActualStart = false;
  #actualStartBaselineSec = 0;
  #actualStartPlayPerfMs: number | null = null;
  #actualStartPlayingPerfMs: number | null = null;

  readonly #milestones: DiagnosticMilestones = {
    sessionStarted: null,
    firstSocketConnect: null,
    firstRoomJoinAck: null,
    firstClockSyncCompleted: null,
    firstRoomStateReceived: null,
    firstRoomStateWithSource: null,
    controllerCreated: null,
    joinedPlaybackClicked: null,
    firstPlayCommandApplied: null,
    firstPlayingEvent: null,
    firstVideoAdvance: null,
  };

  readonly #onVisibilityChange = (): void => {
    this.recordEvent('doc:visibilitychange', {
      visibilityState: this.#getVisibilityState(),
    });
  };

  constructor(options: SyncDiagnosticsOptions) {
    const sampleIntervalMs = options.sampleIntervalMs ?? 500;
    const samplesCapacity = options.samplesCapacity ?? 600;
    const eventsCapacity = options.eventsCapacity ?? 1_000;
    const minWindowMs = options.effectiveRateMinWindowMs ?? 3_000;
    const maxWindowMs = options.effectiveRateMaxWindowMs ?? 5_000;

    this.#dateNowFn = options.dateNowFn ?? (() => Date.now());
    this.#perfNowFn =
      options.perfNowFn ??
      (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.#getVisibilityState =
      options.getVisibilityState ??
      (() => (typeof document !== 'undefined' ? document.visibilityState : 'unknown'));
    this.#onUpdate = options.onUpdate;

    const defaultTimeOrigin =
      typeof performance !== 'undefined' && Number.isFinite(performance.timeOrigin)
        ? performance.timeOrigin
        : null;

    this.#meta = {
      roomId: options.roomId,
      clientId: options.clientId,
      clientName: options.clientName,
      url:
        options.url ??
        (typeof window !== 'undefined' ? window.location.href : ''),
      userAgent:
        options.userAgent ??
        (typeof navigator !== 'undefined' ? navigator.userAgent : ''),
      platform:
        options.platform ??
        (typeof navigator !== 'undefined' ? navigator.platform : ''),
      timeOriginMs:
        options.timeOriginMs !== undefined ? options.timeOriginMs : defaultTimeOrigin,
      sampleIntervalMs,
      effectiveRateWindowMs: {
        min: minWindowMs,
        max: maxWindowMs,
      },
      samplesCapacity,
      eventsCapacity,
      samplesTotalPushed: 0,
      samplesDropped: 0,
      eventsTotalPushed: 0,
      eventsDropped: 0,
    };

    this.#samples = new RingBuffer<DiagnosticSample>(samplesCapacity);
    this.#events = new RingBuffer<DiagnosticEvent>(eventsCapacity);
    this.#effectiveRateEstimator = new EffectiveRateEstimator({
      minWindowMs,
      maxWindowMs,
    });

    this.#setMilestone('sessionStarted', {
      sampleIntervalMs,
      effectiveRateMinWindowMs: minWindowMs,
      effectiveRateMaxWindowMs: maxWindowMs,
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.#onVisibilityChange, {
        passive: true,
      });
    }

    if (sampleIntervalMs > 0) {
      this.#sampleTimer = setInterval(() => {
        this.sampleNow();
      }, sampleIntervalMs);
    }
  }

  #clockFields(): {
    dateNowMs: number;
    perfNowMs: number;
    serverNowMs: number | null;
    offsetMs: number | null;
    minRttMs: number | null;
  } {
    const dateNowMs = this.#dateNowFn();
    const perfNowMs = round2(this.#perfNowFn());
    if (!this.#clockSync) {
      return {
        dateNowMs,
        perfNowMs,
        serverNowMs: null,
        offsetMs: null,
        minRttMs: null,
      };
    }
    return {
      dateNowMs,
      perfNowMs,
      serverNowMs: round2(this.#clockSync.serverNowMs()),
      offsetMs: round2(this.#clockSync.getOffsetMs()),
      minRttMs: round2(this.#clockSync.getMinRttMs()),
    };
  }

  #setMilestone(
    name: keyof DiagnosticMilestones,
    details?: Record<string, unknown>,
  ): void {
    if (this.#milestones[name] !== null) return;
    const clock = this.#clockFields();
    this.#milestones[name] = {
      ...clock,
      ...(details ? { details } : {}),
    };
  }

  #isHtml5VideoActive(): boolean {
    if (!this.#video) return false;
    const kind = this.#roomState?.source?.kind;
    if (!kind) return true;
    return kind === 'html5' || kind === 'hls';
  }

  #getActualSec(): number | null {
    if (this.#adapter) {
      const value = this.#adapter.getTime();
      return Number.isFinite(value) ? round4(value) : null;
    }
    if (!this.#video) return null;
    const value = this.#video.currentTime;
    return Number.isFinite(value) ? round4(value) : null;
  }

  #getPlaybackState(): {
    paused: boolean | null;
    readyState: number | null;
    seeking: boolean | null;
    videoPlaybackRate: number | null;
    videoDefaultPlaybackRate: number | null;
    networkState: number | null;
  } {
    const html5Active = this.#isHtml5VideoActive();
    const video = this.#video;
    const adapterState = this.#adapter?.getPlaybackState?.();
    if (adapterState) {
      return {
        paused: adapterState.paused,
        readyState: adapterState.readyState,
        seeking: Boolean(adapterState.seeking),
        videoPlaybackRate: Number.isFinite(adapterState.playbackRate)
          ? round4(adapterState.playbackRate)
          : null,
        videoDefaultPlaybackRate:
          html5Active && video && Number.isFinite(video.defaultPlaybackRate)
            ? round4(video.defaultPlaybackRate)
            : null,
        networkState: html5Active && video ? video.networkState : null,
      };
    }

    return {
      paused: video ? video.paused : null,
      readyState: video ? video.readyState : null,
      seeking: video ? video.seeking : null,
      videoPlaybackRate:
        video && Number.isFinite(video.playbackRate)
          ? round4(video.playbackRate)
          : null,
      videoDefaultPlaybackRate:
        html5Active && video && Number.isFinite(video.defaultPlaybackRate)
          ? round4(video.defaultPlaybackRate)
          : null,
      networkState: html5Active && video ? video.networkState : null,
    };
  }

  #getTargetSec(serverNowMs: number | null): number | null {
    if (!this.#roomState || !this.#roomState.source || serverNowMs === null) {
      return null;
    }
    return round4(computeTargetPosition(this.#roomState, serverNowMs));
  }

  #buildSnapshot(serverNowMs: number | null): DiagnosticSnapshot {
    const targetSec = this.#getTargetSec(serverNowMs);
    const actualSec = this.#getActualSec();
    const driftSec =
      targetSec !== null && actualSec !== null
        ? round4(targetSec - actualSec)
        : null;
    const playback = this.#getPlaybackState();

    return {
      targetSec,
      actualSec,
      driftSec,
      leadSec: this.#leadSec,
      leadSamplesCount: this.#leadSamplesCount,
      requestedRate: round4(this.#requestedRate),
      videoPlaybackRate: playback.videoPlaybackRate,
      videoDefaultPlaybackRate: playback.videoDefaultPlaybackRate,
      effectiveRateEstimate: this.#effectiveRateEstimator.getEstimate(),
      readyState: playback.readyState,
      networkState: playback.networkState,
      paused: playback.paused,
      seeking: playback.seeking,
      buffering: this.#buffering,
      reportedBuffering: this.#reportedBuffering,
      visibilityState: this.#getVisibilityState(),
    };
  }

  #armActualStart(perfNowMs: number): void {
    if (this.#awaitingActualStart) return;
    this.#awaitingActualStart = true;
    const current = this.#getActualSec();
    this.#actualStartBaselineSec = current !== null ? current : 0;
    this.#actualStartPlayPerfMs = perfNowMs;
    this.#actualStartPlayingPerfMs = null;
  }

  #checkActualStart(perfNowMs: number): void {
    if (!this.#awaitingActualStart) return;
    const playback = this.#getPlaybackState();
    if (playback.paused !== false || playback.seeking === true) return;

    const currentSec = this.#getActualSec();
    if (currentSec === null) return;

    const delta = currentSec - this.#actualStartBaselineSec;
    if (delta > 0.01 && delta < 5.0) {
      const elapsedSincePlayMs =
        this.#actualStartPlayPerfMs !== null
          ? round2(perfNowMs - this.#actualStartPlayPerfMs)
          : null;
      const elapsedSincePlayingEventMs =
        this.#actualStartPlayingPerfMs !== null
          ? round2(perfNowMs - this.#actualStartPlayingPerfMs)
          : null;
      const baselineSec = round4(this.#actualStartBaselineSec);

      this.#awaitingActualStart = false;
      this.#actualStartPlayPerfMs = null;
      this.#actualStartPlayingPerfMs = null;

      const clock = this.#clockFields();
      const targetSec = this.#getTargetSec(clock.serverNowMs);
      const actualSec = round4(currentSec);
      const driftSec =
        targetSec !== null ? round4(targetSec - actualSec) : null;

      const details = {
        baselineSec,
        actualSec,
        targetSec,
        driftSec,
        elapsedSincePlayMs,
        elapsedSincePlayingEventMs,
      };

      this.#setMilestone('firstVideoAdvance', details);
      this.recordEvent('video:actual_start', details);
    }
  }

  #detachVideo(): void {
    for (const cleanup of this.#videoCleanups) {
      cleanup();
    }
    this.#videoCleanups = [];
    this.#video = null;
  }

  attachClockSync(clockSync: ClockSync | null): void {
    this.#clockSync = clockSync;
  }

  attachVideo(video: HTMLVideoElement): void {
    if (this.#destroyed || this.#video === video) return;
    this.#detachVideo();
    this.#video = video;

    for (const eventName of MEDIA_EVENTS) {
      const handler = () => {
        const perfNowMs = round2(this.#perfNowFn());
        if (eventName === 'play') {
          this.#armActualStart(perfNowMs);
        } else if (eventName === 'playing') {
          this.#setMilestone('firstPlayingEvent', {
            readyState: video.readyState,
            actualSec: this.#getActualSec(),
          });
          if (this.#awaitingActualStart && this.#actualStartPlayingPerfMs === null) {
            this.#actualStartPlayingPerfMs = perfNowMs;
          }
        } else if (eventName === 'pause') {
          this.#awaitingActualStart = false;
          this.#actualStartPlayPerfMs = null;
          this.#actualStartPlayingPerfMs = null;
          this.#effectiveRateEstimator.reset();
        } else if (eventName === 'seeked') {
          this.#effectiveRateEstimator.reset();
          if (this.#awaitingActualStart && Number.isFinite(video.currentTime)) {
            this.#actualStartBaselineSec = video.currentTime;
          }
        }

        const extra: Record<string, unknown> | undefined =
          eventName === 'error'
            ? {
                errorCode: video.error?.code ?? null,
                errorMessage: video.error?.message ?? null,
              }
            : undefined;

        this.recordEvent(`media:${eventName}`, extra);

        if (eventName === 'error') {
          this.recordPlayerError(`MEDIA_${video.error?.code ?? 'UNKNOWN'}`, {
            message: video.error?.message ?? 'HTMLVideoElement error',
          });
        }
      };

      video.addEventListener(eventName, handler, { passive: true });
      this.#videoCleanups.push(() => {
        video.removeEventListener(eventName, handler);
      });
    }

    const onTimeUpdate = () => {
      if (this.#awaitingActualStart) {
        this.#checkActualStart(round2(this.#perfNowFn()));
      }
    };
    video.addEventListener('timeupdate', onTimeUpdate, { passive: true });
    this.#videoCleanups.push(() => {
      video.removeEventListener('timeupdate', onTimeUpdate);
    });
  }

  #detachAdapter(): void {
    for (const unsub of this.#adapterUnsubs) {
      unsub();
    }
    this.#adapterUnsubs = [];
    this.#adapter = null;
  }

  instrumentAdapter(inner: PlayerAdapter): PlayerAdapter {
    this.#detachAdapter();
    this.#adapter = inner;

    this.#adapterUnsubs.push(
      inner.on('ready', () => {
        this.recordEvent('adapter:ready');
      }),
      inner.on('play', () => {
        const perfNowMs = round2(this.#perfNowFn());
        if (!this.#isHtml5VideoActive()) {
          this.#setMilestone('firstPlayingEvent', {
            readyState: this.#getPlaybackState().readyState,
            actualSec: this.#getActualSec(),
          });
          if (this.#awaitingActualStart && this.#actualStartPlayingPerfMs === null) {
            this.#actualStartPlayingPerfMs = perfNowMs;
          }
        }
        this.recordEvent('adapter:play');
      }),
      inner.on('pause', () => {
        if (!this.#isHtml5VideoActive()) {
          this.#awaitingActualStart = false;
          this.#actualStartPlayPerfMs = null;
          this.#actualStartPlayingPerfMs = null;
          this.#effectiveRateEstimator.reset();
        }
        this.recordEvent('adapter:pause');
      }),
      inner.on('seek', (timeSec) => {
        if (!this.#isHtml5VideoActive()) {
          this.#effectiveRateEstimator.reset();
          if (this.#awaitingActualStart && Number.isFinite(timeSec)) {
            this.#actualStartBaselineSec = timeSec;
          }
        }
        this.recordEvent('adapter:seek', {
          timeSec: Number.isFinite(timeSec) ? round4(timeSec) : null,
        });
      }),
      inner.on('buffering', (isBuffering) => {
        this.#buffering = isBuffering;
        this.recordEvent('adapter:buffering', { buffering: isBuffering });
      }),
      inner.on('ad', (isAd) => {
        this.recordEvent('adapter:ad', { inAd: isAd });
      }),
      inner.on('ended', () => {
        this.recordEvent('adapter:ended');
      }),
    );

    const diag = this;

    const wrapped: PlayerAdapter = {
      load(source) {
        diag.#effectiveRateEstimator.reset();
        diag.recordEvent('adapter:command', {
          command: 'load',
          sourceKind: source.kind,
          sourceUrl: source.url,
          startSec: source.startSec ?? null,
        });
        const p = inner.load(source);
        void p.then(
          () => {
            diag.recordEvent('adapter:load_resolved', {
              sourceKind: source.kind,
              sourceUrl: source.url,
            });
          },
          (err: unknown) => {
            diag.recordPlayerError('LOAD_REJECTED', err);
          },
        );
        return p;
      },

      play() {
        const perfNowMs = round2(diag.#perfNowFn());
        diag.#setMilestone('firstPlayCommandApplied', {
          readyState: diag.#getPlaybackState().readyState,
          actualSec: diag.#getActualSec(),
        });
        diag.#armActualStart(perfNowMs);
        diag.recordEvent('adapter:command', { command: 'play' });
        const p = inner.play();
        void p.then(
          () => {
            diag.recordEvent('adapter:play_resolved');
          },
          (err: unknown) => {
            diag.recordPlayerError('PLAY_REJECTED', err);
          },
        );
        return p;
      },

      pause() {
        diag.#effectiveRateEstimator.reset();
        diag.recordEvent('adapter:command', { command: 'pause' });
        inner.pause();
      },

      seek(sec) {
        const fromSec = round4(inner.getTime());
        diag.#effectiveRateEstimator.reset();
        if (diag.#awaitingActualStart) {
          diag.#actualStartBaselineSec = sec;
        }
        diag.recordEvent('adapter:command', {
          command: 'seek',
          fromSec,
          toSec: round4(sec),
        });
        inner.seek(sec);
      },

      getTime() {
        return inner.getTime();
      },

      getDuration() {
        return inner.getDuration();
      },

      on(event, cb) {
        return inner.on(event, cb);
      },

      destroy() {
        diag.#detachAdapter();
        inner.destroy();
      },
    };

    if (inner.setRate) {
      const innerSetRate = inner.setRate.bind(inner);
      wrapped.setRate = (rate: number) => {
        const prevRequestedRate = round4(diag.#requestedRate);
        const videoPlaybackRateBefore =
          diag.#video && Number.isFinite(diag.#video.playbackRate)
            ? round4(diag.#video.playbackRate)
            : null;
        diag.#requestedRate = rate;
        innerSetRate(rate);
        const videoPlaybackRateAfter =
          diag.#video && Number.isFinite(diag.#video.playbackRate)
            ? round4(diag.#video.playbackRate)
            : null;
        diag.recordEvent('adapter:command', {
          command: 'setRate',
          rate: round4(rate),
          prevRequestedRate,
          videoPlaybackRateBefore,
          videoPlaybackRateAfter,
        });
      };
    }

    if (inner.getPlaybackState) {
      const innerGetPlaybackState = inner.getPlaybackState.bind(inner);
      wrapped.getPlaybackState = () => innerGetPlaybackState();
    }

    return wrapped;
  }

  sampleNow(): DiagnosticSample {
    const clock = this.#clockFields();
    const playback = this.#getPlaybackState();
    if (playback.paused === false && playback.seeking !== true) {
      const actualSec = this.#getActualSec();
      if (actualSec !== null) {
        this.#effectiveRateEstimator.push(clock.perfNowMs, actualSec);
        this.#checkActualStart(clock.perfNowMs);
      }
    } else if (this.#adapter || this.#video) {
      this.#effectiveRateEstimator.reset();
    }

    const snapshot = this.#buildSnapshot(clock.serverNowMs);
    const sample: DiagnosticSample = {
      ...snapshot,
      dateNowMs: clock.dateNowMs,
      perfNowMs: clock.perfNowMs,
      serverNowMs: clock.serverNowMs,
      offsetMs: clock.offsetMs,
      minRttMs: clock.minRttMs,
      currentRttMs:
        this.#currentRttMs !== null ? round2(this.#currentRttMs) : null,
      currentRttPerfMs:
        this.#currentRttPerfMs !== null ? round2(this.#currentRttPerfMs) : null,
      seq: this.#roomState ? this.#roomState.seq : null,
      roomPlaying: this.#roomState ? this.#roomState.playing : null,
      roomWaitingForCount: this.#roomState
        ? this.#roomState.waitingFor.length
        : null,
    };

    this.#samples.push(sample);
    this.#onUpdate?.();
    return sample;
  }

  recordEvent(type: string, data?: Record<string, unknown>): void {
    if (this.#destroyed) return;
    const clock = this.#clockFields();
    const snapshot = this.#buildSnapshot(clock.serverNowMs);
    this.#events.push({
      dateNowMs: clock.dateNowMs,
      perfNowMs: clock.perfNowMs,
      serverNowMs: clock.serverNowMs,
      offsetMs: clock.offsetMs,
      type,
      snapshot,
      ...(data ? { data } : {}),
    });
  }

  recordSocketConnect(): void {
    this.#setMilestone('firstSocketConnect');
    this.recordEvent('socket:connect');
  }

  recordSocketDisconnect(reason?: string): void {
    this.recordEvent('socket:disconnect', reason ? { reason } : undefined);
  }

  recordSocketError(kind: string, message: string): void {
    this.recordEvent('socket:error', { kind, message });
  }

  recordPing(sample: DiagnosticPingSample): void {
    this.#currentRttMs = sample.rttDateMs;
    this.#currentRttPerfMs = sample.rttPerfMs;
    this.recordEvent('clock:ping', {
      clientSentMs: sample.clientSentMs,
      serverMs: sample.serverMs,
      rttDateMs: round2(sample.rttDateMs),
      rttPerfMs: round2(sample.rttPerfMs),
      sampleOffsetMs: round2(sample.sampleOffsetMs),
    });
  }

  recordPingTimeout(clientSentMs: number): void {
    this.recordEvent('clock:ping_timeout', { clientSentMs });
  }

  recordClockSyncUpdate(offsetMs: number, minRttMs: number): void {
    this.recordEvent('clock:sync_update', {
      offsetMs: round2(offsetMs),
      minRttMs: round2(minRttMs),
    });
  }

  recordClockSyncCompleted(
    trigger: string,
    result: { offsetMs: number; minRttMs: number },
    durationMs: number,
  ): void {
    const details = {
      trigger,
      controllerAlreadyCreated: this.#milestones.controllerCreated !== null,
      durationMs: round2(durationMs),
      offsetMs: round2(result.offsetMs),
      minRttMs: round2(result.minRttMs),
    };
    this.#setMilestone('firstClockSyncCompleted', details);
    this.recordEvent('clock:sync_completed', details);
  }

  recordRoomJoinAck(ack: RoomJoinAck): void {
    if (ack.ok) {
      this.#roomState = ack.snapshot.state;
      this.#setMilestone('firstRoomJoinAck', {
        seq: ack.snapshot.state.seq,
        hasSource: ack.snapshot.state.source !== null,
        playing: ack.snapshot.state.playing,
        serverNowMs: ack.snapshot.serverNowMs,
      });
      this.#setMilestone('firstRoomStateReceived', {
        via: 'room:join_ack',
        seq: ack.snapshot.state.seq,
        hasSource: ack.snapshot.state.source !== null,
        playing: ack.snapshot.state.playing,
      });
      if (ack.snapshot.state.source) {
        this.#setMilestone('firstRoomStateWithSource', {
          via: 'room:join_ack',
          seq: ack.snapshot.state.seq,
          sourceKind: ack.snapshot.state.source.kind,
          playing: ack.snapshot.state.playing,
        });
      }
      this.recordEvent('room:join_ack', {
        ok: true,
        seq: ack.snapshot.state.seq,
        hasSource: ack.snapshot.state.source !== null,
        playing: ack.snapshot.state.playing,
        anchorPositionSec: ack.snapshot.state.anchorPositionSec,
        anchorServerMs: ack.snapshot.state.anchorServerMs,
        rate: ack.snapshot.state.rate,
        waitingFor: ack.snapshot.state.waitingFor,
        serverNowMs: ack.snapshot.serverNowMs,
      });
    } else {
      this.recordEvent('room:join_ack', {
        ok: false,
        code: ack.code,
        message: ack.message,
      });
    }
  }

  recordRoomStateEvent(payload: RoomStateEventPayload): void {
    this.#roomState = payload.state;
    this.#setMilestone('firstRoomStateReceived', {
      via: 'room:state',
      reason: payload.reason ?? null,
      seq: payload.state.seq,
      hasSource: payload.state.source !== null,
      playing: payload.state.playing,
    });
    if (payload.state.source) {
      this.#setMilestone('firstRoomStateWithSource', {
        via: 'room:state',
        reason: payload.reason ?? null,
        seq: payload.state.seq,
        sourceKind: payload.state.source.kind,
        playing: payload.state.playing,
      });
    }
    this.recordEvent('room:state_received', {
      reason: payload.reason ?? null,
      actorId: payload.actorId ?? null,
      seq: payload.state.seq,
      playing: payload.state.playing,
      anchorPositionSec: payload.state.anchorPositionSec,
      anchorServerMs: payload.state.anchorServerMs,
      rate: payload.state.rate,
      waitingFor: payload.state.waitingFor,
      sourceKind: payload.state.source?.kind ?? null,
      serverNowMs: payload.serverNowMs,
    });
  }

  recordControllerCreated(): void {
    const details = {
      clockSyncCompletedYet: this.#milestones.firstClockSyncCompleted !== null,
      offsetMs: this.#clockSync ? round2(this.#clockSync.getOffsetMs()) : null,
      minRttMs: this.#clockSync ? round2(this.#clockSync.getMinRttMs()) : null,
    };
    this.#setMilestone('controllerCreated', details);
    this.recordEvent('controller:created', details);
  }

  recordJoinPlaybackClicked(): void {
    const clock = this.#clockFields();
    const details = {
      clockSyncCompletedYet: this.#milestones.firstClockSyncCompleted !== null,
      readyState: this.#getPlaybackState().readyState,
      actualSec: this.#getActualSec(),
      targetSec: this.#getTargetSec(clock.serverNowMs),
    };
    this.#setMilestone('joinedPlaybackClicked', details);
    this.recordEvent('user:join_playback', details);
  }

  recordAdapterDebug(event: PlayerDebugEvent): void {
    this.recordEvent(`${event.adapter}:${event.stage}`, event.details);
  }

  recordCommandSent(cmd: SyncCommand): void {
    this.recordEvent('sync:command_sent', {
      command: cmd,
    });
  }

  recordCommandAck(cmd: SyncCommand, res: SyncCommandAck): void {
    if (!res.ok && res.state) {
      this.#roomState = res.state;
    }
    this.recordEvent('sync:command_ack', {
      commandType: cmd.type,
      baseSeq: cmd.baseSeq,
      ok: res.ok,
      ...(res.ok
        ? { seq: res.state.seq, serverNowMs: res.serverNowMs }
        : {
            code: res.code,
            message: res.message,
            serverSeq: res.state?.seq ?? null,
          }),
    });
  }

  recordReportedBuffering(buffering: boolean): void {
    this.#reportedBuffering = buffering;
    this.recordEvent('sync:buffering_sent', { buffering });
  }

  recordTelemetry(telemetry: SyncTelemetry): void {
    this.#requestedRate = telemetry.appliedRate;
    const nextLead = telemetry.leadMeasured ? round4(telemetry.leadSec) : null;
    if (
      nextLead !== this.#leadSec ||
      telemetry.leadSamplesCount !== this.#leadSamplesCount
    ) {
      this.#leadSec = nextLead;
      this.#leadSamplesCount = telemetry.leadSamplesCount;
      this.recordEvent('sync:lead_updated', {
        leadSec: nextLead,
        leadMeasured: telemetry.leadMeasured,
        leadSamplesCount: telemetry.leadSamplesCount,
      });
    }
  }

  recordAutoplayBlocked(blocked: boolean): void {
    this.recordEvent('player:autoplay_blocked', { blocked });
  }

  recordPlayerError(code: string | null, err: unknown): void {
    if (code === null && err === null) return;
    const formatted =
      typeof err === 'object' && err !== null && 'message' in err
        ? { message: String((err as { message: unknown }).message) }
        : formatError(err);
    this.recordEvent('player:error', {
      code: code ?? 'UNKNOWN',
      ...formatted,
    });
  }

  getLiveSnapshot(): SyncDiagnosticsLiveSnapshot {
    const events = this.#events.toArray();
    return {
      lastSample: this.#samples.latest(),
      samplesCount: this.#samples.size,
      samplesDropped: this.#samples.droppedCount,
      eventsCount: this.#events.size,
      eventsDropped: this.#events.droppedCount,
      milestones: { ...this.#milestones },
      recentEvents: events.slice(-15).reverse(),
    };
  }

  exportReport(): SyncDiagnosticsExport {
    const exportedAtDateMs = this.#dateNowFn();
    return {
      schemaVersion: 1,
      exportedAtIso: new Date(exportedAtDateMs).toISOString(),
      exportedAtDateMs,
      exportedAtPerfMs: round2(this.#perfNowFn()),
      session: {
        ...this.#meta,
        samplesTotalPushed: this.#samples.totalPushed,
        samplesDropped: this.#samples.droppedCount,
        eventsTotalPushed: this.#events.totalPushed,
        eventsDropped: this.#events.droppedCount,
      },
      milestones: { ...this.#milestones },
      samples: this.#samples.toArray(),
      events: this.#events.toArray(),
    };
  }

  exportJson(pretty = false): string {
    const report = this.exportReport();
    return pretty ? JSON.stringify(report, null, 2) : JSON.stringify(report);
  }

  clearBuffers(): void {
    this.#samples.clear();
    this.#events.clear();
    this.#onUpdate?.();
  }

  detachMedia(): void {
    this.#detachVideo();
    this.#detachAdapter();
    this.#clockSync = null;
    this.#effectiveRateEstimator.reset();
    this.#awaitingActualStart = false;
    this.#actualStartPlayPerfMs = null;
    this.#actualStartPlayingPerfMs = null;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    if (this.#sampleTimer !== null) {
      clearInterval(this.#sampleTimer);
      this.#sampleTimer = null;
    }
    this.detachMedia();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.#onVisibilityChange);
    }
  }
}
