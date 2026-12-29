import { describe, expect, it } from 'vitest';
import type { RoomState, SyncCommand } from '@watch-together/shared';
import type { PlayerAdapter, PlayerEventMap, PlayerEventName } from '../players/types';
import { ClockSync } from './clockSync';
import { EchoGuard } from './echoGuard';
import { SyncController } from './syncController';

class FakePlayerAdapter implements PlayerAdapter {
  time = 0;
  duration = 60;
  playing = false;
  rate = 1;
  #listeners = new Map<PlayerEventName, Set<Function>>();

  async load(): Promise<void> {
    this.time = 0;
    this.playing = false;
    this.emit('ready');
  }

  async play(): Promise<void> {
    this.playing = true;
    // Simulate async browser media event firing slightly after programmatic call.
    queueMicrotask(() => this.emit('play'));
  }

  pause(): void {
    this.playing = false;
    queueMicrotask(() => this.emit('pause'));
  }

  seek(sec: number): void {
    this.time = sec;
    queueMicrotask(() => this.emit('seek', sec));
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

describe('EchoGuard', () => {
  it('suppresses events during runRemote and within TTL windows', () => {
    let now = 1_000;
    const guard = new EchoGuard(() => now);

    guard.runRemote(() => {
      expect(guard.shouldSuppress('pause')).toBe(true);
    });
    expect(guard.shouldSuppress('pause')).toBe(false);

    guard.markProgrammatic('pause', { ttlMs: 500 });
    expect(guard.shouldSuppress('pause')).toBe(true);
    now += 600;
    expect(guard.shouldSuppress('pause')).toBe(false);
  });

  it('allows user seek far away from programmatic seek target', () => {
    let now = 1_000;
    const guard = new EchoGuard(() => now);
    guard.markProgrammatic('seek', { targetSec: 10, ttlMs: 800 });

    expect(guard.shouldSuppress('seek', 10.2)).toBe(true);
    expect(guard.shouldSuppress('seek', 25.0)).toBe(false);
  });

  it('suppresses programmatic seek completion even after 3 seconds (past old 1.2s TTL) and allows subsequent user seek', () => {
    let now = 1_000;
    const guard = new EchoGuard(() => now);

    guard.markProgrammatic('seek', { targetSec: 40 });
    now += 3_000;

    // Delayed seeked event from programmatic seek must still be suppressed and consumed.
    expect(guard.shouldSuppress('seek', 40.05)).toBe(true);
    // Next seek event after completion must be treated as a user seek.
    expect(guard.shouldSuppress('seek', 40.1)).toBe(false);
  });

  it('clears superseded rapid seeks on final seeked and aborts pending seeks on far user scrub', () => {
    const guard = new EchoGuard(() => 1_000);

    guard.markProgrammatic('seek', { targetSec: 20 });
    guard.markProgrammatic('seek', { targetSec: 30 });
    // Browser only emits seeked for final position 30 -> clears both 20 and 30.
    expect(guard.shouldSuppress('seek', 30)).toBe(true);
    expect(guard.shouldSuppress('seek', 20)).toBe(false);

    // User scrubs far away (120) while slow programmatic seek (40) is pending.
    guard.markProgrammatic('seek', { targetSec: 40 });
    expect(guard.shouldSuppress('seek', 120)).toBe(false);
    // Pending seek was aborted by the user scrub.
    expect(guard.shouldSuppress('seek', 40)).toBe(false);
  });

  it('prevents infinite pause/play/seek feedback loop between two SyncControllers', async () => {
    let now = 10_000;
    let state: RoomState = {
      seq: 1,
      source: {
        kind: 'html5',
        url: '/test-video.mp4',
        originalInput: '/test-video.mp4',
      },
      playing: false,
      anchorPositionSec: 0,
      anchorServerMs: now,
      rate: 1,
      waitingFor: [],
    };

    const emittedCommands: Array<{ who: string; cmd: SyncCommand }> = [];
    const adapterA = new FakePlayerAdapter();
    const adapterB = new FakePlayerAdapter();
    const clock = new ClockSync(async (c) => ({ clientSentMs: c, serverMs: now }), {
      nowFn: () => now,
      samples: 1,
      sampleDelayMs: 0,
    });

    const controllers: SyncController[] = [];
    const dispatch = (who: string, cmd: SyncCommand) => {
      emittedCommands.push({ who, cmd });
      if (cmd.baseSeq !== state.seq) return;
      if (cmd.type === 'play') {
        state = {
          ...state,
          seq: state.seq + 1,
          playing: true,
          anchorPositionSec: cmd.positionSec ?? state.anchorPositionSec,
          anchorServerMs: now,
        };
      } else if (cmd.type === 'pause') {
        state = {
          ...state,
          seq: state.seq + 1,
          playing: false,
          anchorPositionSec: cmd.positionSec ?? state.anchorPositionSec,
          anchorServerMs: now,
        };
      } else if (cmd.type === 'seek') {
        state = {
          ...state,
          seq: state.seq + 1,
          anchorPositionSec: cmd.positionSec,
          anchorServerMs: now,
        };
      }
      for (const c of controllers) {
        void c.applyRoomState(state);
      }
    };

    const ctrlA = new SyncController(
      adapterA,
      clock,
      {
        sendCommand: (cmd) => dispatch('A', cmd),
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );
    const ctrlB = new SyncController(
      adapterB,
      clock,
      {
        sendCommand: (cmd) => dispatch('B', cmd),
        sendBuffering: () => {},
        sendAd: () => {},
        requestState: () => {},
        onAutoplayBlocked: () => {},
        onError: () => {},
      },
      { nowFn: () => now, driftIntervalMs: 60_000 },
    );
    controllers.push(ctrlA, ctrlB);

    await ctrlA.applyRoomState(state);
    await ctrlB.applyRoomState(state);
    await ctrlA.joinPlayback();
    await ctrlB.joinPlayback();

    emittedCommands.length = 0;

    ctrlA.userPlay();
    await new Promise((r) => setTimeout(r, 10));
    expect(emittedCommands.length).toBe(1);
    expect(state.seq).toBe(2);
    expect(adapterA.playing).toBe(true);
    expect(adapterB.playing).toBe(true);

    ctrlB.userPause();
    await new Promise((r) => setTimeout(r, 10));
    expect(emittedCommands.length).toBe(2);
    expect(state.seq).toBe(3);
    expect(adapterA.playing).toBe(false);
    expect(adapterB.playing).toBe(false);

    ctrlA.userSeek(18);
    await new Promise((r) => setTimeout(r, 10));
    expect(emittedCommands.length).toBe(3);
    expect(state.seq).toBe(4);
    expect(adapterA.time).toBe(18);
    expect(adapterB.time).toBe(18);

    ctrlA.destroy();
    ctrlB.destroy();
  });
});
