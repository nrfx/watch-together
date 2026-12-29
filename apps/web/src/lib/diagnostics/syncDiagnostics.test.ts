import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoomState } from '@watch-together/shared';
import type {
  PlayerAdapter,
  PlayerEventMap,
  PlayerEventName,
} from '../players/types';
import type { ClockSync } from '../sync/clockSync';
import { isDebugModeEnabled, SyncDiagnostics } from './syncDiagnostics';

class FakeVideoElement extends EventTarget {
  currentTime = 0;
  duration = 120;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  readyState = 4;
  networkState = 1;
  paused = true;
  seeking = false;
  error: { code: number; message: string } | null = null;
}

class FakeAdapter implements PlayerAdapter {
  video: FakeVideoElement;
  loadPromise: Promise<void> = Promise.resolve();
  playPromise: Promise<void> = Promise.resolve();
  #listeners = new Map<PlayerEventName, Set<Function>>();
  destroyed = false;

  constructor(video: FakeVideoElement) {
    this.video = video;
  }

  load(): Promise<void> {
    return this.loadPromise;
  }

  play(): Promise<void> {
    return this.playPromise;
  }

  pause(): void {
    this.video.paused = true;
  }

  seek(sec: number): void {
    this.video.currentTime = sec;
  }

  getTime(): number {
    return this.video.currentTime;
  }

  getDuration(): number {
    return this.video.duration;
  }

  setRate(rate: number): void {
    this.video.playbackRate = rate;
  }

  on<K extends PlayerEventName>(event: K, cb: PlayerEventMap[K]): () => void {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    set.add(cb);
    return () => set.delete(cb);
  }

  emit<K extends PlayerEventName>(
    event: K,
    ...args: Parameters<PlayerEventMap[K]>
  ): void {
    for (const cb of this.#listeners.get(event) ?? []) {
      cb(...args);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.#listeners.clear();
  }
}

const sampleSource = {
  kind: 'html5' as const,
  url: '/test-video.mp4',
  originalInput: '/test-video.mp4',
};

function makeFakeClockSync(
  nowFn: () => number,
  offsetMs: number,
  minRttMs: number,
): ClockSync {
  return {
    serverNowMs: () => nowFn() + offsetMs,
    getOffsetMs: () => offsetMs,
    getMinRttMs: () => minRttMs,
  } as unknown as ClockSync;
}

describe('isDebugModeEnabled', () => {
  it('enables diagnostics strictly when debug=1 is present', () => {
    expect(isDebugModeEnabled('?debug=1')).toBe(true);
    expect(isDebugModeEnabled('?foo=bar&debug=1')).toBe(true);
    expect(isDebugModeEnabled('?debug=0')).toBe(false);
    expect(isDebugModeEnabled('?debug=true')).toBe(false);
    expect(isDebugModeEnabled('')).toBe(false);
  });
});

describe('SyncDiagnostics', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('captures required fields and separates requestedRate, videoPlaybackRate, and effectiveRateEstimate', () => {
    let dateMs = 1_700_000_000_000;
    let perfMs = 100;
    let visibility = 'visible';

    const video = new FakeVideoElement();
    const rawAdapter = new FakeAdapter(video);

    const diag = new SyncDiagnostics({
      roomId: 'room-1',
      clientId: 'client-a',
      clientName: 'Алиса',
      sampleIntervalMs: 0,
      dateNowFn: () => dateMs,
      perfNowFn: () => perfMs,
      getVisibilityState: () => visibility,
    });

    diag.attachClockSync(makeFakeClockSync(() => dateMs, 150, 7));
    diag.attachVideo(video as unknown as HTMLVideoElement);
    const wrapped = diag.instrumentAdapter(rawAdapter);

    const roomState: RoomState = {
      seq: 3,
      source: sampleSource,
      playing: true,
      anchorPositionSec: 10,
      anchorServerMs: dateMs + 150,
      rate: 1,
      waitingFor: [],
    };
    diag.recordRoomStateEvent({ state: roomState, serverNowMs: dateMs + 150, reason: 'play' });
    diag.recordPing({
      clientSentMs: dateMs - 10,
      serverMs: dateMs + 145,
      rttDateMs: 10,
      rttPerfMs: 9.5,
      sampleOffsetMs: 150,
    });

    // Simulate requested rate 1.05x reflected in DOM video.playbackRate,
    // while actual media currentTime advances at 1.00x (e.g. stalled AVPlayer rate).
    video.paused = false;
    video.currentTime = 10;
    video.defaultPlaybackRate = 1.0;
    wrapped.setRate?.(1.05);

    let sample = diag.sampleNow();
    for (let i = 1; i <= 8; i += 1) {
      dateMs += 500;
      perfMs += 500;
      video.currentTime = 10 + i * 0.5;
      sample = diag.sampleNow();
    }

    expect(sample.dateNowMs).toBe(dateMs);
    expect(sample.perfNowMs).toBe(perfMs);
    expect(sample.serverNowMs).toBe(dateMs + 150);
    expect(sample.offsetMs).toBe(150);
    expect(sample.minRttMs).toBe(7);
    expect(sample.currentRttMs).toBe(10);
    expect(sample.currentRttPerfMs).toBe(9.5);
    expect(sample.targetSec).toBeCloseTo(14, 3);
    expect(sample.actualSec).toBeCloseTo(14, 3);
    expect(sample.driftSec).toBeCloseTo(0, 3);
    expect(sample.requestedRate).toBe(1.05);
    expect(sample.videoPlaybackRate).toBe(1.05);
    expect(sample.videoDefaultPlaybackRate).toBe(1.0);
    expect(sample.effectiveRateEstimate).toBeCloseTo(1.0, 3);
    expect(sample.readyState).toBe(4);
    expect(sample.networkState).toBe(1);
    expect(sample.paused).toBe(false);
    expect(sample.seeking).toBe(false);
    expect(sample.buffering).toBe(false);
    expect(sample.reportedBuffering).toBe(false);
    expect(sample.visibilityState).toBe('visible');
    expect(sample.leadSec).toBeNull();
    expect(sample.leadSamplesCount).toBe(0);

    diag.recordTelemetry({
      driftSec: 0.42,
      offsetMs: 150,
      minRttMs: 7,
      appliedRate: 1,
      leadSec: 0.42,
      leadMeasured: true,
      leadSamplesCount: 1,
    });
    const sampleWithLead = diag.sampleNow();
    expect(sampleWithLead.leadSec).toBe(0.42);
    expect(sampleWithLead.leadSamplesCount).toBe(1);
    const leadEvt = diag
      .exportReport()
      .events.find((e) => e.type === 'sync:lead_updated');
    expect(leadEvt?.data).toEqual({
      leadSec: 0.42,
      leadMeasured: true,
      leadSamplesCount: 1,
    });

    visibility = 'hidden';
    diag.recordEvent('doc:visibilitychange', { visibilityState: visibility });
    const sampleHidden = diag.sampleNow();
    expect(sampleHidden.visibilityState).toBe('hidden');

    diag.destroy();
  });

  it('tracks media events, preserves adapter promise identity, logs errors, and omits setRate when absent', async () => {
    let dateMs = 1_000;
    let perfMs = 10;
    const video = new FakeVideoElement();
    const rawAdapter = new FakeAdapter(video);

    const diag = new SyncDiagnostics({
      roomId: 'room-2',
      clientId: 'client-b',
      clientName: 'Боб',
      sampleIntervalMs: 0,
      dateNowFn: () => dateMs,
      perfNowFn: () => perfMs,
      getVisibilityState: () => 'visible',
    });

    diag.attachVideo(video as unknown as HTMLVideoElement);
    const wrapped = diag.instrumentAdapter(rawAdapter);

    // Promise identity must be unchanged.
    const loadDeferred = Promise.resolve();
    rawAdapter.loadPromise = loadDeferred;
    expect(wrapped.load(sampleSource)).toBe(loadDeferred);

    const playErr = Object.assign(new Error('blocked'), { name: 'NotAllowedError' });
    const playDeferred = Promise.reject(playErr);
    rawAdapter.playPromise = playDeferred;
    const returnedPlay = wrapped.play();
    expect(returnedPlay).toBe(playDeferred);
    await expect(returnedPlay).rejects.toThrow('blocked');

    // Allow passive side-branch promise handlers to flush.
    await Promise.resolve();
    await Promise.resolve();

    video.readyState = 2;
    video.dispatchEvent(new Event('play'));
    video.dispatchEvent(new Event('waiting'));
    video.dispatchEvent(new Event('stalled'));
    video.dispatchEvent(new Event('playing'));
    video.dispatchEvent(new Event('ratechange'));
    video.dispatchEvent(new Event('seeked'));
    video.dispatchEvent(new Event('pause'));
    video.error = { code: 2, message: 'network failure' };
    video.dispatchEvent(new Event('error'));

    rawAdapter.emit('buffering', true);
    diag.recordReportedBuffering(true);
    wrapped.seek(5);
    wrapped.pause();

    const report = diag.exportReport();
    const eventTypes = report.events.map((e) => e.type);
    for (const expected of [
      'media:play',
      'media:playing',
      'media:pause',
      'media:waiting',
      'media:stalled',
      'media:ratechange',
      'media:seeked',
      'media:error',
      'adapter:buffering',
      'sync:buffering_sent',
      'adapter:command',
      'player:error',
    ]) {
      expect(eventTypes).toContain(expected);
    }

    const playErrEvent = report.events.find(
      (e) => e.type === 'player:error' && e.data?.code === 'PLAY_REJECTED',
    );
    expect(playErrEvent).toBeDefined();

    // Inner adapter without setRate must remain without setRate after instrumentation.
    const noRateAdapter: PlayerAdapter = {
      load: () => Promise.resolve(),
      play: () => Promise.resolve(),
      pause: () => {},
      seek: () => {},
      getTime: () => 0,
      getDuration: () => 0,
      on: () => () => {},
      destroy: () => {},
    };
    const wrappedNoRate = diag.instrumentAdapter(noRateAdapter);
    expect(wrappedNoRate.setRate).toBeUndefined();

    diag.destroy();
  });

  it('records all startup milestones and ignores seek jumps when detecting firstVideoAdvance', () => {
    let dateMs = 20_000;
    let perfMs = 50;
    const video = new FakeVideoElement();
    const rawAdapter = new FakeAdapter(video);

    const diag = new SyncDiagnostics({
      roomId: 'room-3',
      clientId: 'client-c',
      clientName: 'Алиса',
      sampleIntervalMs: 0,
      dateNowFn: () => dateMs,
      perfNowFn: () => perfMs,
      getVisibilityState: () => 'visible',
    });

    diag.attachClockSync(makeFakeClockSync(() => dateMs, 42, 6));
    diag.attachVideo(video as unknown as HTMLVideoElement);
    const wrapped = diag.instrumentAdapter(rawAdapter);

    diag.recordSocketConnect();
    perfMs += 10;
    diag.recordRoomJoinAck({
      ok: true,
      uploadToken: 'test-token',
      snapshot: {
        roomId: 'room-3',
        selfId: 'client-c',
        maxParticipants: 2,
        serverNowMs: dateMs + 42,
        participants: [],
        state: {
          seq: 1,
          source: sampleSource,
          playing: true,
          anchorPositionSec: 5,
          anchorServerMs: dateMs + 42,
          rate: 1,
          waitingFor: [],
        },
      },
    });
    perfMs += 100;
    diag.recordClockSyncCompleted('room_join', { offsetMs: 42, minRttMs: 6 }, 100);
    perfMs += 20;
    diag.recordControllerCreated();
    perfMs += 20;
    diag.recordJoinPlaybackClicked();
    perfMs += 5;

    void wrapped.play();
    video.paused = false;

    // Programmatic seek jumps currentTime to 5s -> must NOT trigger firstVideoAdvance.
    wrapped.seek(5);
    video.dispatchEvent(new Event('timeupdate'));
    expect(diag.exportReport().milestones.firstVideoAdvance).toBeNull();

    // Media starts decoding and emits playing.
    perfMs += 300;
    video.dispatchEvent(new Event('playing'));

    // First real forward frame progression after seek baseline.
    perfMs += 150;
    dateMs += 150;
    video.currentTime = 5.15;
    video.dispatchEvent(new Event('timeupdate'));

    const { milestones } = diag.exportReport();
    expect(milestones.sessionStarted).not.toBeNull();
    expect(milestones.firstSocketConnect).not.toBeNull();
    expect(milestones.firstRoomJoinAck).not.toBeNull();
    expect(milestones.firstClockSyncCompleted).not.toBeNull();
    expect(milestones.firstRoomStateReceived).not.toBeNull();
    expect(milestones.firstRoomStateWithSource).not.toBeNull();
    expect(milestones.controllerCreated).not.toBeNull();
    expect(milestones.joinedPlaybackClicked).not.toBeNull();
    expect(milestones.firstPlayCommandApplied).not.toBeNull();
    expect(milestones.firstPlayingEvent).not.toBeNull();
    expect(milestones.firstVideoAdvance).not.toBeNull();
    expect(milestones.firstVideoAdvance?.details).toMatchObject({
      baselineSec: 5,
      actualSec: 5.15,
      elapsedSincePlayMs: 450,
      elapsedSincePlayingEventMs: 150,
    });

    diag.destroy();
  });

  it('exports valid JSON with ring-buffer overflow counts and stops cleanly on destroy()', () => {
    let perfMs = 0;
    const video = new FakeVideoElement();
    const diag = new SyncDiagnostics({
      roomId: 'room-4',
      clientId: 'client-d',
      clientName: 'Боб',
      sampleIntervalMs: 0,
      samplesCapacity: 3,
      eventsCapacity: 4,
      dateNowFn: () => 1_700_000_000_000 + perfMs,
      perfNowFn: () => perfMs,
      getVisibilityState: () => 'visible',
    });

    diag.attachVideo(video as unknown as HTMLVideoElement);
    for (let i = 0; i < 6; i += 1) {
      perfMs += 100;
      diag.sampleNow();
      diag.recordEvent(`custom:${i}`);
    }

    const parsed = JSON.parse(diag.exportJson()) as ReturnType<SyncDiagnostics['exportReport']>;
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.session.samplesTotalPushed).toBe(6);
    expect(parsed.session.samplesDropped).toBe(3);
    expect(parsed.samples).toHaveLength(3);
    expect(parsed.session.eventsTotalPushed).toBe(6);
    expect(parsed.session.eventsDropped).toBe(2);
    expect(parsed.events.map((e) => e.type)).toEqual([
      'custom:2',
      'custom:3',
      'custom:4',
      'custom:5',
    ]);

    diag.destroy();
    const eventsAfterDestroy = diag.exportReport().events.length;
    video.dispatchEvent(new Event('play'));
    diag.recordEvent('after:destroy');
    expect(diag.exportReport().events.length).toBe(eventsAfterDestroy);
  });

  it('reads time, playback state, effectiveRate, and milestones from embed adapter instead of hidden <video>', () => {
    let dateMs = 1_700_000_010_000;
    let perfMs = 100;

    // Hidden/inactive <video> stays stuck at 0 / paused / readyState 0.
    const hiddenVideo = new FakeVideoElement();
    hiddenVideo.currentTime = 0;
    hiddenVideo.paused = true;
    hiddenVideo.readyState = 0;
    hiddenVideo.networkState = 0;
    hiddenVideo.seeking = false;

    let adapterTime = 10;
    let adapterPaused = true;
    let adapterReadyState = 4;
    let adapterSeeking = false;
    const listeners = new Map<PlayerEventName, Set<Function>>();
    const embedAdapter: PlayerAdapter = {
      load: () => Promise.resolve(),
      play: () => {
        adapterPaused = false;
        return Promise.resolve();
      },
      pause: () => {
        adapterPaused = true;
      },
      seek: (sec) => {
        adapterTime = sec;
      },
      getTime: () => adapterTime,
      getDuration: () => 300,
      getPlaybackState: () => ({
        paused: adapterPaused,
        readyState: adapterReadyState,
        playbackRate: 1,
        seeking: adapterSeeking,
      }),
      on: (event, cb) => {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(cb);
        return () => set.delete(cb);
      },
      destroy: () => {
        listeners.clear();
      },
    };
    const emitAdapter = <K extends PlayerEventName>(
      event: K,
      ...args: Parameters<PlayerEventMap[K]>
    ) => {
      for (const cb of listeners.get(event) ?? []) {
        cb(...args);
      }
    };

    const diag = new SyncDiagnostics({
      roomId: 'room-embed',
      clientId: 'client-e',
      clientName: 'Алиса',
      sampleIntervalMs: 0,
      dateNowFn: () => dateMs,
      perfNowFn: () => perfMs,
      getVisibilityState: () => 'visible',
    });

    diag.attachClockSync(makeFakeClockSync(() => dateMs, 0, 5));
    diag.attachVideo(hiddenVideo as unknown as HTMLVideoElement);
    const wrapped = diag.instrumentAdapter(embedAdapter);

    const ytSource = {
      kind: 'youtube' as const,
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      videoId: 'dQw4w9WgXcQ',
      originalInput: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    };
    diag.recordRoomStateEvent({
      state: {
        seq: 1,
        source: ytSource,
        playing: true,
        anchorPositionSec: 10,
        anchorServerMs: dateMs,
        rate: 1,
        waitingFor: [],
      },
      serverNowMs: dateMs,
      reason: 'play',
    });

    emitAdapter('ready');
    void wrapped.play();
    emitAdapter('play');

    let sample = diag.sampleNow();
    for (let i = 1; i <= 8; i += 1) {
      dateMs += 500;
      perfMs += 500;
      adapterTime = 10 + i * 0.5;
      sample = diag.sampleNow();
    }

    expect(sample.actualSec).toBeCloseTo(14, 3);
    expect(sample.targetSec).toBeCloseTo(14, 3);
    expect(sample.driftSec).toBeCloseTo(0, 3);
    expect(sample.paused).toBe(false);
    expect(sample.readyState).toBe(4);
    expect(sample.seeking).toBe(false);
    expect(sample.videoPlaybackRate).toBe(1);
    expect(sample.networkState).toBeNull();
    expect(sample.videoDefaultPlaybackRate).toBeNull();
    expect(sample.effectiveRateEstimate).toBeCloseTo(1.0, 2);

    emitAdapter('seek', 25);
    emitAdapter('ad', true);
    emitAdapter('pause');

    const report = diag.exportReport();
    expect(report.milestones.firstPlayingEvent).not.toBeNull();
    expect(report.milestones.firstVideoAdvance).not.toBeNull();

    const eventTypes = new Set(report.events.map((e) => e.type));
    for (const expected of [
      'adapter:ready',
      'adapter:play',
      'adapter:pause',
      'adapter:seek',
      'adapter:ad',
      'video:actual_start',
    ]) {
      expect(eventTypes.has(expected), `expected ${expected}`).toBe(true);
    }

    diag.destroy();
  });

  it('records adapter debug events such as VK loading stages in JSON export', () => {
    const diag = new SyncDiagnostics({
      roomId: 'room-vk',
      clientId: 'client-v',
      clientName: 'Боб',
      sampleIntervalMs: 0,
      dateNowFn: () => 5_000,
      perfNowFn: () => 50,
      getVisibilityState: () => 'visible',
    });

    diag.recordAdapterDebug({
      adapter: 'vk',
      stage: 'iframe_mounted',
      details: { embedOrigin: 'https://vkvideo.ru', hasHash: true },
    });

    const report = diag.exportReport();
    const evt = report.events.find((e) => e.type === 'vk:iframe_mounted');
    expect(evt).toBeDefined();
    expect(evt?.data).toEqual({ embedOrigin: 'https://vkvideo.ru', hasHash: true });

    diag.destroy();
  });
});
