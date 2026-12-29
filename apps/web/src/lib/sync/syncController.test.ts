import { describe, expect, it } from 'vitest';
import type { RoomState, SyncCommand } from '@watch-together/shared';
import type { PlayerAdapter, PlayerEventMap, PlayerEventName } from '../players/types';
import { ClockSync } from './clockSync';
import { SyncController } from './syncController';

class DeferredFakeAdapter implements PlayerAdapter {
  time = 0;
  duration = 60;
  rate = 1;
  playCount = 0;
  pauseCount = 0;
  #pendingResolve: (() => void) | null = null;
  #pendingReject: ((err: unknown) => void) | null = null;
  #listeners = new Map<PlayerEventName, Set<Function>>();

  async load(): Promise<void> {
    this.time = 0;
    this.emit('ready');
  }

  play(): Promise<void> {
    this.playCount += 1;
    return new Promise<void>((resolve, reject) => {
      this.#pendingResolve = resolve;
      this.#pendingReject = reject;
    });
  }

  resolvePendingPlay(): void {
    const fn = this.#pendingResolve;
    this.#pendingResolve = null;
    this.#pendingReject = null;
    fn?.();
  }

  rejectPendingPlay(err: unknown): void {
    const fn = this.#pendingReject;
    this.#pendingResolve = null;
    this.#pendingReject = null;
    fn?.(err);
  }

  pause(): void {
    this.pauseCount += 1;
  }

  seek(sec: number): void {
    this.time = sec;
  }

  getTime(): number {
    return this.time;
  }

  getDuration(): number {
    return this.duration;
  }

  setRate(rate: number): void {
    this.rate = rate;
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
    this.#listeners.clear();
  }
}

const source = {
  kind: 'html5' as const,
  url: '/test-video.mp4',
  originalInput: '/test-video.mp4',
};

function makeClock(nowFn: () => number): ClockSync {
  return new ClockSync(async (c) => ({ clientSentMs: c, serverMs: nowFn() }), {
    nowFn,
    samples: 1,
    sampleDelayMs: 0,
  });
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 10));
}

describe('SyncController pending play() race handling', () => {
  it('applies pause immediately without waiting for pending play() and re-checks state when play() resolves', async () => {
    const now = 10_000;
    const adapter = new DeferredFakeAdapter();
    const sentCommands: SyncCommand[] = [];
    const autoplayEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: (cmd) => sentCommands.push(cmd),
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: (blocked) => autoplayEvents.push(blocked),
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const loadedState: RoomState = {
      seq: 1,
      source,
      playing: false,
      anchorPositionSec: 0,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(loadedState);
    await ctrl.joinPlayback();

    const playingState: RoomState = {
      ...loadedState,
      seq: 2,
      playing: true,
      anchorServerMs: now,
    };
    void ctrl.applyRoomState(playingState);
    await flushMicrotasks();
    expect(adapter.playCount).toBe(1);

    const pauseBefore = adapter.pauseCount;
    const pausedState: RoomState = {
      ...playingState,
      seq: 3,
      playing: false,
      anchorServerMs: now,
    };

    // Must resolve immediately even though adapter.play() is still pending.
    const pauseResult = await Promise.race([
      ctrl.applyRoomState(pausedState).then(() => 'applied' as const),
      new Promise<'timed_out'>((r) => setTimeout(() => r('timed_out'), 100)),
    ]);
    expect(pauseResult).toBe('applied');
    expect(adapter.pauseCount).toBe(pauseBefore + 1);

    // When the stale play() finally resolves, controller must re-check room state and stay paused.
    adapter.resolvePendingPlay();
    await flushMicrotasks();

    expect(adapter.pauseCount).toBeGreaterThanOrEqual(pauseBefore + 2);
    expect(sentCommands).toEqual([]);
    expect(autoplayEvents).not.toContain(true);

    ctrl.destroy();
  });

  it('does not flag autoplayBlocked when pending play() rejects with AbortError after pause arrived', async () => {
    const now = 10_000;
    const adapter = new DeferredFakeAdapter();
    const autoplayEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: (blocked) => autoplayEvents.push(blocked),
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const loadedState: RoomState = {
      seq: 1,
      source,
      playing: false,
      anchorPositionSec: 0,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(loadedState);
    await ctrl.joinPlayback();

    const playingState: RoomState = {
      ...loadedState,
      seq: 2,
      playing: true,
      anchorServerMs: now,
    };
    void ctrl.applyRoomState(playingState);
    await flushMicrotasks();

    const pausedState: RoomState = {
      ...playingState,
      seq: 3,
      playing: false,
      anchorServerMs: now,
    };
    await Promise.race([
      ctrl.applyRoomState(pausedState),
      new Promise((r) => setTimeout(r, 100)),
    ]);

    const abortErr = Object.assign(new Error('interrupted by pause'), {
      name: 'AbortError',
    });
    adapter.rejectPendingPlay(abortErr);
    await flushMicrotasks();

    expect(autoplayEvents).not.toContain(true);
    ctrl.destroy();
  });

  it('flags autoplayBlocked when play() rejects with NotAllowedError while room is still playing', async () => {
    const now = 10_000;
    const adapter = new DeferredFakeAdapter();
    const autoplayEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: (blocked) => autoplayEvents.push(blocked),
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const loadedState: RoomState = {
      seq: 1,
      source,
      playing: false,
      anchorPositionSec: 0,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(loadedState);
    await ctrl.joinPlayback();

    const playingState: RoomState = {
      ...loadedState,
      seq: 2,
      playing: true,
      anchorServerMs: now,
    };
    void ctrl.applyRoomState(playingState);
    await flushMicrotasks();

    const notAllowedErr = Object.assign(new Error('not allowed'), {
      name: 'NotAllowedError',
    });
    adapter.rejectPendingPlay(notAllowedErr);
    await flushMicrotasks();

    expect(autoplayEvents).toContain(true);
    ctrl.destroy();
  });
});

class DelayedFakeAdapter implements PlayerAdapter {
  time = 0;
  duration = 300;
  rate = 1;
  paused = true;
  readyState = 4;
  seekCalls: Array<{ sec: number; atMs: number }> = [];
  setRateCalls: Array<{ rate: number; atMs: number }> = [];
  playCalls = 0;
  pauseCalls = 0;
  #pendingDelayMs = 0;
  #delays: number[];
  #delayIdx = 0;
  #nowFn: () => number;
  #listeners = new Map<PlayerEventName, Set<Function>>();

  constructor(nowFn: () => number, delaysSec: number[]) {
    this.#nowFn = nowFn;
    this.#delays = delaysSec;
  }

  #nextDelayMs(): number {
    const fallback = this.#delays[this.#delays.length - 1] ?? 0;
    const sec = this.#delays[this.#delayIdx] ?? fallback;
    this.#delayIdx += 1;
    return sec * 1_000;
  }

  advance(dtMs: number): void {
    if (this.paused || dtMs <= 0) return;
    const consumed = Math.min(this.#pendingDelayMs, dtMs);
    this.#pendingDelayMs -= consumed;
    const movingMs = dtMs - consumed;
    if (movingMs > 0) {
      this.time = Math.min(this.duration, this.time + (movingMs / 1_000) * this.rate);
    }
  }

  async load(): Promise<void> {
    this.time = 0;
    this.paused = true;
    this.#pendingDelayMs = 0;
    this.emit('ready');
  }

  play(): Promise<void> {
    this.playCalls += 1;
    if (this.paused) {
      this.paused = false;
      this.#pendingDelayMs = this.#nextDelayMs();
    }
    return Promise.resolve();
  }

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
    this.#pendingDelayMs = 0;
  }

  seek(sec: number): void {
    this.seekCalls.push({ sec, atMs: this.#nowFn() });
    this.time = sec;
    if (!this.paused) {
      this.#pendingDelayMs = this.#nextDelayMs();
    }
  }

  getTime(): number {
    return this.time;
  }

  getDuration(): number {
    return this.duration;
  }

  setRate(rate: number): void {
    this.setRateCalls.push({ rate, atMs: this.#nowFn() });
    this.rate = rate;
  }

  getPlaybackState(): { paused: boolean; readyState: number; playbackRate: number } {
    return {
      paused: this.paused,
      readyState: this.readyState,
      playbackRate: this.rate,
    };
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
    this.#listeners.clear();
  }
}

describe('SyncController lead-compensated seek sync (0.3-0.5s play/seek delay model)', () => {
  it('measures 0.42s lag at 1.5s on first unmeasured play, applies one corrective seek, and never calls setRate over 120s', async () => {
    let now = 10_000;
    // Consistent 0.42s delay on play() and playing seek(), matching the 0.3-0.5s device model.
    const adapter = new DelayedFakeAdapter(() => now, [0.42]);
    let lastTelemetry: Record<string, unknown> | null = null;

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
        onTelemetry: (t) => {
          lastTelemetry = t as unknown as Record<string, unknown>;
        },
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const loadedState: RoomState = {
      seq: 1,
      source,
      playing: false,
      anchorPositionSec: 0,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(loadedState);
    await ctrl.joinPlayback();
    adapter.seekCalls.length = 0;

    const playingState: RoomState = {
      ...loadedState,
      seq: 2,
      playing: true,
      anchorPositionSec: 0,
      anchorServerMs: now,
    };
    await ctrl.applyRoomState(playingState);
    await flushMicrotasks();

    // Advance 1.5s in 100ms steps checking drift every 500ms.
    for (let elapsed = 0; elapsed < 1_500; elapsed += 100) {
      now += 100;
      adapter.advance(100);
      if ((elapsed + 100) % 500 === 0) {
        ctrl.checkDriftNow();
      }
    }

    // At t = 1.5s, unmeasured drift (~0.42s > 0.25s) triggers ONE corrective seek to target + drift (~1.92s).
    expect(adapter.seekCalls).toHaveLength(1);
    expect(adapter.seekCalls[0]?.sec ?? 0).toBeCloseTo(1.92, 2);
    expect(lastTelemetry?.leadMeasured).toBe(true);
    expect((lastTelemetry?.leadSec as number) ?? 0).toBeCloseTo(0.42, 2);
    expect(adapter.setRateCalls).toHaveLength(0);

    // Next 120s of playback: |drift| < 0.05s, zero extra seeks, zero setRate calls.
    for (let elapsed = 0; elapsed < 120_000; elapsed += 1_000) {
      now += 1_000;
      adapter.advance(1_000);
      ctrl.checkDriftNow();
    }

    expect(Math.abs((lastTelemetry?.driftSec as number) ?? 99)).toBeLessThan(0.05);
    expect(adapter.seekCalls).toHaveLength(1);
    expect(adapter.setRateCalls).toHaveLength(0);

    ctrl.destroy();
  });

  it('compensates subsequent plays and seeks with rolling median lead across 0.30-0.50s delays without double-counting, while paused seek uses exact target', async () => {
    let now = 20_000;
    const delays = [0.35, 0.45, 0.38, 0.50, 0.32];
    const adapter = new DelayedFakeAdapter(() => now, delays);
    let lastTelemetry: Record<string, unknown> | null = null;

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
        onTelemetry: (t) => {
          lastTelemetry = t as unknown as Record<string, unknown>;
        },
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const advanceWithChecks = (ms: number) => {
      for (let e = 0; e < ms; e += 100) {
        now += 100;
        adapter.advance(100);
        if ((e + 100) % 500 === 0) {
          ctrl.checkDriftNow();
        }
      }
    };

    const baseState: RoomState = {
      seq: 1,
      source,
      playing: false,
      anchorPositionSec: 0,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(baseState);
    await ctrl.joinPlayback();
    adapter.seekCalls.length = 0;

    // 1st play (unmeasured, delay=0.35s): at 1.5s records 0.35s and applies one-shot seek (delay=0.45s).
    await ctrl.applyRoomState({
      ...baseState,
      seq: 2,
      playing: true,
      anchorPositionSec: 0,
      anchorServerMs: now,
    });
    await flushMicrotasks();
    advanceWithChecks(1_500);
    expect(adapter.seekCalls).toHaveLength(1);
    expect((lastTelemetry?.leadSec as number) ?? 0).toBeCloseTo(0.35, 2);

    // Passive follow-up at +1.5s records observedLag = 0.35 + (0.45 - 0.35) = 0.45 -> median([0.35, 0.45]) = 0.40s.
    advanceWithChecks(1_500);
    expect((lastTelemetry?.leadSec as number) ?? 0).toBeCloseTo(0.4, 2);

    // 2nd seek while playing (delay=0.38s): must seek directly to target + 0.40s.
    adapter.seekCalls.length = 0;
    await ctrl.applyRoomState({
      ...baseState,
      seq: 3,
      playing: true,
      anchorPositionSec: 50,
      anchorServerMs: now,
    });
    await flushMicrotasks();
    expect(adapter.seekCalls).toHaveLength(1);
    expect(adapter.seekCalls[0]?.sec ?? 0).toBeCloseTo(50.4, 2);
    advanceWithChecks(1_500);
    // Residual after settling: target=51.5, actual=50.4 + (1.5-0.38) = 51.52 -> drift ≈ -0.02s!
    expect(Math.abs((lastTelemetry?.driftSec as number) ?? 99)).toBeLessThan(0.1);
    // No double-counting: observedLag = 0.40 + (-0.02) = 0.38 -> median([0.35, 0.38, 0.45]) = 0.38s.
    expect((lastTelemetry?.leadSec as number) ?? 0).toBeCloseTo(0.38, 2);
    expect(adapter.seekCalls).toHaveLength(1);

    // Pause, then seek while paused to 100s: must land on EXACT 100.0 (NO + lead).
    await ctrl.applyRoomState({
      ...baseState,
      seq: 4,
      playing: false,
      anchorPositionSec: 51.5,
      anchorServerMs: now,
    });
    await flushMicrotasks();
    adapter.seekCalls.length = 0;
    await ctrl.applyRoomState({
      ...baseState,
      seq: 5,
      playing: false,
      anchorPositionSec: 100,
      anchorServerMs: now,
    });
    await flushMicrotasks();
    expect(adapter.seekCalls).toHaveLength(1);
    expect(adapter.seekCalls[0]?.sec ?? 0).toBeCloseTo(100, 2);

    // Resume playing from 100s (delay=0.50s): must seek to target + 0.38s.
    adapter.seekCalls.length = 0;
    await ctrl.applyRoomState({
      ...baseState,
      seq: 6,
      playing: true,
      anchorPositionSec: 100,
      anchorServerMs: now,
    });
    await flushMicrotasks();
    expect(adapter.seekCalls).toHaveLength(1);
    expect(adapter.seekCalls[0]?.sec ?? 0).toBeCloseTo(100.38, 2);
    advanceWithChecks(1_500);
    // Residual: 0.38 - 0.50 = -0.12s -> well under 0.20s, zero extra seeks!
    expect(Math.abs((lastTelemetry?.driftSec as number) ?? 99)).toBeLessThan(0.2);
    expect(adapter.seekCalls).toHaveLength(1);
    expect((lastTelemetry?.leadSec as number) ?? 0).toBeCloseTo(0.415, 2); // median([0.35, 0.38, 0.45, 0.50])

    // 3rd seek while playing (delay=0.32s): uses median 0.415s directly.
    adapter.seekCalls.length = 0;
    await ctrl.applyRoomState({
      ...baseState,
      seq: 7,
      playing: true,
      anchorPositionSec: 150,
      anchorServerMs: now,
    });
    await flushMicrotasks();
    expect(adapter.seekCalls).toHaveLength(1);
    expect(adapter.seekCalls[0]?.sec ?? 0).toBeCloseTo(150.415, 2);
    advanceWithChecks(1_500);
    expect(Math.abs((lastTelemetry?.driftSec as number) ?? 99)).toBeLessThan(0.2);
    expect(adapter.seekCalls).toHaveLength(1);
    expect(adapter.setRateCalls).toHaveLength(0);

    ctrl.destroy();
  });

  it('seeks in steady state only when |drift| > 0.35s for > 3s and at most once per 10s, with zero setRate calls', async () => {
    let now = 30_000;
    const adapter = new DelayedFakeAdapter(() => now, [0.0]);
    let lastTelemetry: Record<string, unknown> | null = null;

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
        onTelemetry: (t) => {
          lastTelemetry = t as unknown as Record<string, unknown>;
        },
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const baseState: RoomState = {
      seq: 1,
      source,
      playing: false,
      anchorPositionSec: 10,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(baseState);
    await ctrl.joinPlayback();
    await ctrl.applyRoomState({ ...baseState, seq: 2, playing: true, anchorServerMs: now });
    await flushMicrotasks();

    // Pass initial 1.5s grace window cleanly.
    for (let i = 0; i < 2; i += 1) {
      now += 1_000;
      adapter.advance(1_000);
      ctrl.checkDriftNow();
    }
    adapter.seekCalls.length = 0;

    // Inject 0.50s stall: must NOT seek at +1s, +2s, +3s; seeks only once sustained > 3s (+4s).
    adapter.time -= 0.5;
    now += 1_000; adapter.advance(1_000); ctrl.checkDriftNow(); // exceededSince = now
    expect(adapter.seekCalls).toHaveLength(0);
    now += 1_000; adapter.advance(1_000); ctrl.checkDriftNow(); // sustained 1s
    expect(adapter.seekCalls).toHaveLength(0);
    now += 1_000; adapter.advance(1_000); ctrl.checkDriftNow(); // sustained 2s
    expect(adapter.seekCalls).toHaveLength(0);
    now += 1_000; adapter.advance(1_000); ctrl.checkDriftNow(); // sustained 3s (not > 3s)
    expect(adapter.seekCalls).toHaveLength(0);
    now += 1_000; adapter.advance(1_000); ctrl.checkDriftNow(); // sustained 4s (> 3s) -> seek!
    expect(adapter.seekCalls).toHaveLength(1);
    const firstSeekAt = adapter.seekCalls[0]?.atMs ?? 0;

    // Wait 4s and inject another 0.50s stall; at +8s since first seek (sustained 4s > 3s) must stay blocked by 10s cooldown.
    for (let i = 0; i < 3; i += 1) {
      now += 1_000; adapter.advance(1_000); ctrl.checkDriftNow();
    }
    adapter.time -= 0.5;
    for (let i = 0; i < 6; i += 1) {
      now += 1_000; adapter.advance(1_000); ctrl.checkDriftNow();
    }
    // At +9s since first seek: still blocked!
    expect(now - firstSeekAt).toBe(9_000);
    expect(adapter.seekCalls).toHaveLength(1);

    // At +10s since first seek: cooldown expires -> seek executes!
    now += 1_000; adapter.advance(1_000); ctrl.checkDriftNow();
    expect(now - firstSeekAt).toBe(10_000);
    expect(adapter.seekCalls).toHaveLength(2);
    expect(adapter.setRateCalls).toHaveLength(0);
    expect(Math.abs((lastTelemetry?.driftSec as number) ?? 99)).toBeLessThan(0.55);

    ctrl.destroy();
  });

  it('records small unmeasured lag (0.10s <= 0.25s) without triggering a one-shot corrective seek', async () => {
    let now = 40_000;
    const adapter = new DelayedFakeAdapter(() => now, [0.1]);
    let lastTelemetry: Record<string, unknown> | null = null;

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
        onTelemetry: (t) => {
          lastTelemetry = t as unknown as Record<string, unknown>;
        },
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const baseState: RoomState = {
      seq: 1,
      source,
      playing: false,
      anchorPositionSec: 0,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(baseState);
    await ctrl.joinPlayback();
    adapter.seekCalls.length = 0;

    await ctrl.applyRoomState({ ...baseState, seq: 2, playing: true, anchorServerMs: now });
    await flushMicrotasks();

    for (let elapsed = 0; elapsed < 1_500; elapsed += 500) {
      now += 500;
      adapter.advance(500);
      ctrl.checkDriftNow();
    }

    expect(adapter.seekCalls).toHaveLength(0);
    expect(adapter.setRateCalls).toHaveLength(0);
    expect(lastTelemetry?.leadMeasured).toBe(true);
    expect((lastTelemetry?.leadSec as number) ?? 0).toBeCloseTo(0.1, 2);

    ctrl.destroy();
  });

  it('does not echo a programmatic seek delayed by 3s back to the room, and still allows a subsequent user seek', async () => {
    let now = 50_000;
    const adapter = new DelayedFakeAdapter(() => now, [0.0]);
    const sentCommands: SyncCommand[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: (cmd) => sentCommands.push(cmd),
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const baseState: RoomState = {
      seq: 1,
      source,
      playing: true,
      anchorPositionSec: 10,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(baseState);
    await ctrl.joinPlayback();
    await flushMicrotasks();

    // Remote programmatic seek to 40s.
    await ctrl.applyRoomState({
      ...baseState,
      seq: 2,
      playing: true,
      anchorPositionSec: 40,
      anchorServerMs: now,
    });
    await flushMicrotasks();
    sentCommands.length = 0;

    // 3 seconds pass before seeked(40.02) finally arrives (server target is now 43s, |40.02 - 43| > 0.75).
    now += 3_000;
    adapter.emit('seek', 40.02);
    expect(sentCommands).toEqual([]);

    // Subsequent genuine user scrub to 65s must be forwarded to the room.
    adapter.emit('seek', 65);
    expect(sentCommands).toEqual([
      {
        type: 'seek',
        baseSeq: 2,
        positionSec: 65,
      },
    ]);

    ctrl.destroy();
  });

  it('resets stale autoplayBlocked and inAd flags when switching to a new source', async () => {
    const now = 60_000;
    const adapter = new DeferredFakeAdapter();
    const autoplayEvents: boolean[] = [];
    const adEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: (inAd) => adEvents.push(inAd),
        requestState: () => {},
        onAutoplayBlocked: (blocked) => autoplayEvents.push(blocked),
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const firstSourceState: RoomState = {
      seq: 1,
      source,
      playing: true,
      anchorPositionSec: 0,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.joinPlayback();
    void ctrl.applyRoomState(firstSourceState);
    await flushMicrotasks();

    // Trigger autoplayBlocked and inAd on the first source.
    adapter.rejectPendingPlay(
      Object.assign(new Error('not allowed'), { name: 'NotAllowedError' }),
    );
    await flushMicrotasks();
    adapter.emit('ad', true);

    expect(autoplayEvents).toEqual([false, true]);
    expect(adEvents).toEqual([true]);

    // Switching to a second source must clear both stale flags immediately.
    const secondSource = {
      kind: 'html5' as const,
      url: '/other-video.mp4',
      originalInput: '/other-video.mp4',
    };
    void ctrl.applyRoomState({
      ...firstSourceState,
      seq: 2,
      source: secondSource,
      playing: false,
      anchorServerMs: now,
    });
    await flushMicrotasks();

    expect(autoplayEvents).toEqual([false, true, false]);
    expect(adEvents).toEqual([true, false]);

    ctrl.destroy();
  });

  it('seeks to current room target when user presses play inside embed after autoplayBlocked', async () => {
    const now = 70_000;
    const adapter = new DeferredFakeAdapter();
    const autoplayEvents: boolean[] = [];
    const sentCommands: SyncCommand[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: (cmd) => sentCommands.push(cmd),
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: (blocked) => autoplayEvents.push(blocked),
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const playingState: RoomState = {
      seq: 1,
      source,
      playing: true,
      anchorPositionSec: 40,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.joinPlayback();
    void ctrl.applyRoomState(playingState);
    await flushMicrotasks();

    // Simulate autoplay block while player stays at 0s.
    adapter.time = 0;
    adapter.rejectPendingPlay(
      Object.assign(new Error('not allowed'), { name: 'NotAllowedError' }),
    );
    await flushMicrotasks();
    expect(autoplayEvents).toContain(true);
    sentCommands.length = 0;

    // User clicks Play directly inside the embed iframe.
    adapter.emit('play');
    await flushMicrotasks();

    expect(autoplayEvents.at(-1)).toBe(false);
    expect(Math.abs(adapter.time - 40)).toBeLessThan(0.5);
    expect(sentCommands).toEqual([]);

    ctrl.destroy();
  });
});

describe('SyncController startup self-pause protection', () => {
  it('suppresses startup pause while play() is pending and immediately after play() resolves at 0 advance (iPhone Rutube scenario)', async () => {
    let now = 100_000;
    const adapter = new DeferredFakeAdapter();
    adapter.time = 0;
    adapter.duration = 1_200;
    const sentCommands: SyncCommand[] = [];
    const autoplayEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: (cmd) => sentCommands.push(cmd),
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: (blocked) => autoplayEvents.push(blocked),
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const playingState: RoomState = {
      seq: 28,
      source: {
        kind: 'rutube',
        url: 'https://rutube.ru/video/0b4fecddb9a0673c3a80280c83616a55/',
        embedUrl: 'https://rutube.ru/play/embed/0b4fecddb9a0673c3a80280c83616a55',
        videoId: '0b4fecddb9a0673c3a80280c83616a55',
        originalInput: 'https://rutube.ru/video/0b4fecddb9a0673c3a80280c83616a55/',
      },
      playing: true,
      anchorPositionSec: 868,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };

    await ctrl.applyRoomState(playingState);
    // Match real iPhone log: user clicks Join >1.5s after load (load EchoGuard window expired).
    now += 2_000;
    playingState.anchorPositionSec = 868;
    playingState.anchorServerMs = now;
    await ctrl.joinPlayback();
    await flushMicrotasks();

    // 1. While play() is still pending (even past EchoGuard's 800ms play window), pause must NOT be sent.
    adapter.emit('seek', 868.16);
    adapter.time = 868.16;
    now += 900;
    adapter.emit('pause');
    expect(sentCommands).toEqual([]);

    // 2. Player emits play and resolves play() at 868.16, then immediately pauses with 0 advancement (past EchoGuard play window).
    adapter.emit('play');
    adapter.resolvePendingPlay();
    await flushMicrotasks();

    adapter.emit('pause');
    expect(sentCommands).toEqual([]);
    expect(autoplayEvents).toContain(true);

    // 3. Later, user taps Play inside iframe -> autoplayBlocked clears and seeks to current room target (~872.90).
    now += 4_000;
    adapter.emit('play');
    await flushMicrotasks();
    expect(autoplayEvents.at(-1)).toBe(false);
    expect(adapter.time).toBeCloseTo(872.9, 1);
    expect(sentCommands).toEqual([]);

    // 4. After playback genuinely advances, user pause MUST be forwarded to the room.
    adapter.emit('play');
    adapter.resolvePendingPlay();
    await flushMicrotasks();
    now += 2_000;
    adapter.time += 2.0;
    adapter.emit('pause');
    expect(sentCommands).toEqual([
      {
        type: 'pause',
        baseSeq: 28,
        positionSec: adapter.time,
      },
    ]);

    ctrl.destroy();
  });

  it('forwards genuine quick user pause after playback has actually advanced >= 0.6s', async () => {
    let now = 200_000;
    const adapter = new DeferredFakeAdapter();
    adapter.time = 10;
    adapter.duration = 300;
    const sentCommands: SyncCommand[] = [];
    const autoplayEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: (cmd) => sentCommands.push(cmd),
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: (blocked) => autoplayEvents.push(blocked),
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const loadedState: RoomState = {
      seq: 4,
      source,
      playing: false,
      anchorPositionSec: 10,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(loadedState);
    now += 2_000; // Expire EchoGuard load window.
    await ctrl.joinPlayback();

    const playingState: RoomState = {
      ...loadedState,
      seq: 5,
      playing: true,
      anchorPositionSec: 10,
      anchorServerMs: now,
    };
    void ctrl.applyRoomState(playingState);
    await flushMicrotasks();

    adapter.emit('play');
    adapter.resolvePendingPlay();
    await flushMicrotasks();

    now += 850; // Past EchoGuard 800ms play window, still inside startup grace (1500ms).
    adapter.time = 10.8;
    adapter.emit('pause');

    expect(sentCommands).toEqual([
      {
        type: 'pause',
        baseSeq: 5,
        positionSec: 10.8,
      },
    ]);
    expect(autoplayEvents).not.toContain(true);

    ctrl.destroy();
  });

  it('prevents startup self-pause bounce on delayed play() resolve even if EchoGuard pause window is absent', async () => {
    let now = 300_000;
    const adapter = new DeferredFakeAdapter();
    adapter.time = 0;
    adapter.duration = 600;
    const sentCommands: SyncCommand[] = [];
    const autoplayEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: (cmd) => sentCommands.push(cmd),
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: (blocked) => autoplayEvents.push(blocked),
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const loadedState: RoomState = {
      seq: 11,
      source,
      playing: false,
      anchorPositionSec: 120,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(loadedState);
    now += 2_000; // Expire EchoGuard load window.
    await ctrl.joinPlayback();

    const playingState: RoomState = {
      ...loadedState,
      seq: 12,
      playing: true,
      anchorPositionSec: 120,
      anchorServerMs: now,
    };
    void ctrl.applyRoomState(playingState);
    await flushMicrotasks();

    adapter.emit('seek', 120);
    adapter.time = 120;
    adapter.emit('play');
    adapter.resolvePendingPlay();
    await flushMicrotasks();

    // 1.0s passes after resolve (past EchoGuard play window), still stuck at 120.1s (< 0.25s advance), then bounces to pause.
    now += 1_000;
    adapter.time = 120.1;
    adapter.emit('pause');

    expect(sentCommands).toEqual([]);
    expect(autoplayEvents).toContain(true);

    ctrl.destroy();
  });
});

class ControllableStubAdapter implements PlayerAdapter {
  time = 0;
  duration = 300;
  paused = true;
  readyState = 4;
  seeking = false;
  ignorePause = false;
  ignoreSeek = false;
  #listeners = new Map<PlayerEventName, Set<Function>>();

  async load(): Promise<void> {
    this.time = 0;
    this.paused = true;
    this.readyState = 4;
    this.emit('ready');
  }

  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }

  pause(): void {
    if (this.ignorePause) return;
    this.paused = true;
  }

  seek(sec: number): void {
    if (this.ignoreSeek) return;
    this.time = sec;
  }

  getTime(): number {
    return this.time;
  }

  getDuration(): number {
    return this.duration;
  }

  getPlaybackState(): {
    paused: boolean;
    readyState: number;
    playbackRate: number;
    seeking: boolean;
  } {
    return {
      paused: this.paused,
      readyState: this.readyState,
      playbackRate: 1,
      seeking: this.seeking,
    };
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
    this.#listeners.clear();
  }
}

describe('SyncController unresponsive player detection (adblock hint)', () => {
  it('flags unresponsive when pause() is ignored and clears once player pauses', async () => {
    let now = 10_000;
    const adapter = new ControllableStubAdapter();
    const unresponsiveEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
        onPlayerUnresponsive: (u) => unresponsiveEvents.push(u),
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const base: RoomState = {
      seq: 1,
      source,
      playing: true,
      anchorPositionSec: 10,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(base);
    await ctrl.joinPlayback();
    await flushMicrotasks();

    adapter.time = 12;
    adapter.paused = false;
    adapter.ignorePause = true;

    now += 2_000;
    await ctrl.applyRoomState({
      ...base,
      seq: 2,
      playing: false,
      anchorPositionSec: 12,
      anchorServerMs: now,
    });
    await flushMicrotasks();

    // Advance 3000ms while video keeps playing and ignores pause().
    now += 3_000;
    adapter.time = 15;
    ctrl.checkDriftNow();
    expect(unresponsiveEvents).toContain(true);

    // Once player actually pauses, clear the hint.
    adapter.paused = true;
    adapter.emit('pause');
    expect(unresponsiveEvents.at(-1)).toBe(false);

    ctrl.destroy();
  });

  it('flags unresponsive when playing seek() is ignored and clears on source switch', async () => {
    let now = 20_000;
    const adapter = new ControllableStubAdapter();
    const unresponsiveEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
        onPlayerUnresponsive: (u) => unresponsiveEvents.push(u),
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const base: RoomState = {
      seq: 1,
      source,
      playing: true,
      anchorPositionSec: 1,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(base);
    await ctrl.joinPlayback();
    await flushMicrotasks();
    adapter.time = 1;
    adapter.paused = false;

    // Room seeks from 1s to 12s, but adapter ignores seek() and keeps playing 1s -> 4.6s over 3600ms.
    adapter.ignoreSeek = true;
    await ctrl.applyRoomState({
      ...base,
      seq: 2,
      playing: true,
      anchorPositionSec: 12,
      anchorServerMs: now,
    });
    await flushMicrotasks();

    now += 3_600;
    adapter.time = 4.6;
    ctrl.checkDriftNow();
    expect(unresponsiveEvents).toContain(true);

    // Switching source clears unresponsive flag.
    await ctrl.applyRoomState({
      ...base,
      seq: 3,
      source: {
        kind: 'html5',
        url: '/other.mp4',
        originalInput: '/other.mp4',
      },
      playing: false,
      anchorPositionSec: 0,
      anchorServerMs: now,
    });
    await flushMicrotasks();
    expect(unresponsiveEvents.at(-1)).toBe(false);

    ctrl.destroy();
  });

  it('flags unresponsive when paused seek() is ignored after joinPlayback and clears when seek lands', async () => {
    let now = 30_000;
    const adapter = new ControllableStubAdapter();
    const unresponsiveEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
        onPlayerUnresponsive: (u) => unresponsiveEvents.push(u),
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const base: RoomState = {
      seq: 1,
      source,
      playing: false,
      anchorPositionSec: 0,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    await ctrl.applyRoomState(base);
    await ctrl.joinPlayback();
    await flushMicrotasks();

    adapter.time = 0;
    adapter.paused = true;
    adapter.readyState = 4;
    adapter.ignoreSeek = true;

    await ctrl.applyRoomState({
      ...base,
      seq: 2,
      playing: false,
      anchorPositionSec: 25,
      anchorServerMs: now,
    });
    await flushMicrotasks();

    now += 4_100;
    ctrl.checkDriftNow();
    expect(unresponsiveEvents).toContain(true);

    // Once seek finally lands, clear unresponsive flag.
    adapter.time = 25;
    adapter.emit('seek', 25);
    expect(unresponsiveEvents.at(-1)).toBe(false);

    ctrl.destroy();
  });

  it('produces zero false positives for working player, before joinPlayback, and during ads', async () => {
    let now = 40_000;
    const adapter = new ControllableStubAdapter();
    const unresponsiveEvents: boolean[] = [];

    const ctrl = new SyncController(
      adapter,
      makeClock(() => now),
      {
        sendCommand: () => {},
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
        onPlayerUnresponsive: (u) => unresponsiveEvents.push(u),
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );

    const base: RoomState = {
      seq: 1,
      source,
      playing: false,
      anchorPositionSec: 0,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };
    // Before joinPlayback: ignored seek must NOT flag unresponsive.
    adapter.ignoreSeek = true;
    await ctrl.applyRoomState(base);
    await ctrl.applyRoomState({ ...base, seq: 2, anchorPositionSec: 20, anchorServerMs: now });
    now += 5_000;
    ctrl.checkDriftNow();
    expect(unresponsiveEvents).not.toContain(true);

    // Working player after joinPlayback obeys seek and pause.
    adapter.ignoreSeek = false;
    adapter.ignorePause = false;
    await ctrl.joinPlayback();
    await ctrl.applyRoomState({
      ...base,
      seq: 3,
      playing: true,
      anchorPositionSec: 20,
      anchorServerMs: now,
    });
    now += 2_000;
    adapter.time = 22;
    await ctrl.applyRoomState({
      ...base,
      seq: 4,
      playing: false,
      anchorPositionSec: 22,
      anchorServerMs: now,
    });
    now += 4_500;
    ctrl.checkDriftNow();
    expect(unresponsiveEvents).not.toContain(true);

    // During active ad: ignored pause/seek must NOT flag unresponsive.
    adapter.ignorePause = true;
    adapter.ignoreSeek = true;
    adapter.paused = false;
    adapter.emit('ad', true);
    await ctrl.applyRoomState({
      ...base,
      seq: 5,
      playing: false,
      anchorPositionSec: 40,
      anchorServerMs: now,
    });
    now += 5_000;
    ctrl.checkDriftNow();
    expect(unresponsiveEvents).not.toContain(true);

    ctrl.destroy();
  });
});
