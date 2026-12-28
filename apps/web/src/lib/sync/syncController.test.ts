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
