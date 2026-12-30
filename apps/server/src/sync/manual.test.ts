import { describe, expect, it } from 'vitest';
import { manualTime, type RoomState, type SyncCommand } from '@watch-together/shared';
import { applySyncCommand, createInitialRoomState } from './syncEngine.js';

const url = 'https://example.org/watch';
const initial: RoomState = {
  ...createInitialRoomState(0), source: { kind: 'external', url, originalInput: url },
};

function signal(state: RoomState, action: 'start' | 'pause' | 'resume', now: number) {
  const cmd: SyncCommand = { type: 'manual', action, baseSeq: state.seq };
  const result = applySyncCommand(state, cmd, now);
  if (!result.ok) throw Error(result.message);
  return result.state;
}

describe('manual timer', () => {
  it('counts down against server time, pauses, resumes and resets without ticking the database', () => {
    const start = signal(initial, 'start', 1000);
    expect([1000, 1999, 2000, 3000, 4000].map(t => manualTime(start, t).countdown)).toEqual([3,3,2,1,0]);
    expect(manualTime(start, 3999).elapsed).toBe(0);
    const paused = signal(start, 'pause', 6550);
    expect(manualTime(paused, 30000).elapsed).toBeCloseTo(2.55);
    const resumed = signal(paused, 'resume', 30000);
    expect(manualTime(resumed, 32000).elapsed).toBeCloseTo(4.55);
    expect(manualTime(signal(resumed, 'start', 33000), 33000)).toEqual({ elapsed: 0, countdown: 3 });
    expect(manualTime(signal(start, 'pause', 2500), 8000)).toEqual({ elapsed: 0, countdown: 0 });
  });

  it('isolates manual signals from ordinary controls and rejects stale or invalid transitions', () => {
    const start = signal(initial, 'start', 100);
    expect(applySyncCommand(start, { type: 'manual', action: 'pause', baseSeq: 0 }, 400).ok).toBe(false);
    expect(applySyncCommand(start, { type: 'play', baseSeq: 1 }, 400).ok).toBe(false);
    expect(() => signal(initial, 'resume', 200)).toThrow();
    expect(() => signal({ ...initial, source: {kind:'html5',url,originalInput:url} }, 'start', 0)).toThrow();
  });
});
