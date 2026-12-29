import { describe, expect, it } from 'vitest';
import {
  DriftController,
  LEAD_MEASURE_DELAY_MS,
  STEADY_DRIFT_SUSTAIN_MS,
  STEADY_SEEK_COOLDOWN_MS,
} from './driftController';

describe('DriftController', () => {
  it('never returns playbackRate decisions and stays idle when paused, blocked, or external', () => {
    const ctrl = new DriftController();

    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 20,
        actualSec: 10,
        leadSec: 0.4,
        nowMs: 10_000,
        isPlaying: false,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });

    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 20,
        actualSec: 10,
        leadSec: 0.4,
        nowMs: 15_000,
        isPlaying: true,
        isBlocked: true,
      }),
    ).toEqual({ action: 'none' });

    expect(
      ctrl.evaluate({
        sourceKind: 'external',
        targetSec: 20,
        actualSec: 10,
        leadSec: 0.4,
        nowMs: 20_000,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });
  });

  it('ignores drift within 0.35s and resets sustained timer when drift recovers or flips sign', () => {
    const ctrl = new DriftController();

    // Small drift <= 0.35s never triggers seek.
    for (let t = 0; t <= 20_000; t += 1_000) {
      expect(
        ctrl.evaluate({
          sourceKind: 'html5',
          targetSec: 10.35,
          actualSec: 10.0,
          leadSec: 0.3,
          nowMs: t,
          isPlaying: true,
          isBlocked: false,
        }),
      ).toEqual({ action: 'none' });
    }

    // Positive drift starts sustained window at t=21s, recovers at t=23s, restarts at t=24s.
    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 10.5,
        actualSec: 10.0,
        leadSec: 0.3,
        nowMs: 21_000,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });
    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 10.2,
        actualSec: 10.0,
        leadSec: 0.3,
        nowMs: 23_000,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });
    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 10.5,
        actualSec: 10.0,
        leadSec: 0.3,
        nowMs: 24_000,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });
    // Flip to negative drift resets timer instead of accumulating.
    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 10.0,
        actualSec: 10.5,
        leadSec: 0.3,
        nowMs: 28_000,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });
  });

  it('seeks to target + lead only after |drift| > 0.35s for > 3s, respecting 10s cooldown and 1.5s grace', () => {
    const ctrl = new DriftController();
    ctrl.markAction(0);

    // Inside 1.5s post-action grace window: ignored.
    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 10.8,
        actualSec: 10.0,
        leadSec: 0.4,
        nowMs: LEAD_MEASURE_DELAY_MS - 100,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });

    const start = 2_000;
    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 12.6,
        actualSec: 12.0,
        leadSec: 0.4,
        nowMs: start,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });

    // Exactly 3000ms is NOT strictly greater than 3s.
    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 15.6,
        actualSec: 15.0,
        leadSec: 0.4,
        nowMs: start + STEADY_DRIFT_SUSTAIN_MS,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });

    // At 3500ms sustained -> seek to target + lead.
    const firstSeekAt = start + 3_500;
    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 16.1,
        actualSec: 15.5,
        leadSec: 0.4,
        nowMs: firstSeekAt,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'seek', targetSec: 16.5 });

    // Even if drift stays > 0.35s for > 3s, 10s cooldown blocks repeat seek until firstSeekAt + 10_000.
    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 20.6,
        actualSec: 20.0,
        leadSec: 0.4,
        nowMs: firstSeekAt + 2_000,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });
    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 27.6,
        actualSec: 27.0,
        leadSec: 0.4,
        nowMs: firstSeekAt + STEADY_SEEK_COOLDOWN_MS - 1,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });

    expect(
      ctrl.evaluate({
        sourceKind: 'html5',
        targetSec: 28.0,
        actualSec: 27.4,
        leadSec: 0.4,
        nowMs: firstSeekAt + STEADY_SEEK_COOLDOWN_MS,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'seek', targetSec: 28.4 });
  });
});
