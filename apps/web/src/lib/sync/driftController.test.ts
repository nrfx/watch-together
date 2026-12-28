import { describe, expect, it } from 'vitest';
import { decideDriftCorrection } from './driftController';

describe('decideDriftCorrection', () => {
  it('resets rate when paused or blocked by waitingFor/ad', () => {
    expect(
      decideDriftCorrection({
        sourceKind: 'html5',
        targetSec: 20,
        actualSec: 10,
        nominalRate: 1,
        lastForcedSeekMs: 0,
        nowMs: 10_000,
        isPlaying: false,
        isBlocked: false,
      }),
    ).toEqual({ action: 'reset_rate', rate: 1 });

    expect(
      decideDriftCorrection({
        sourceKind: 'html5',
        targetSec: 20,
        actualSec: 10,
        nominalRate: 1,
        lastForcedSeekMs: 0,
        nowMs: 10_000,
        isPlaying: true,
        isBlocked: true,
      }),
    ).toEqual({ action: 'reset_rate', rate: 1 });
  });

  it('uses playbackRate 0.95–1.05 for HTML5/HLS drift between 0.3s and 2s', () => {
    const behind = decideDriftCorrection({
      sourceKind: 'html5',
      targetSec: 10.6,
      actualSec: 10.0,
      nominalRate: 1,
      lastForcedSeekMs: 0,
      nowMs: 10_000,
      isPlaying: true,
      isBlocked: false,
    });
    expect(behind.action).toBe('rate');
    if (behind.action === 'rate') {
      expect(behind.rate).toBeGreaterThan(1);
      expect(behind.rate).toBeLessThanOrEqual(1.05);
    }

    const ahead = decideDriftCorrection({
      sourceKind: 'hls',
      targetSec: 10.0,
      actualSec: 11.2,
      nominalRate: 1,
      lastForcedSeekMs: 0,
      nowMs: 10_000,
      isPlaying: true,
      isBlocked: false,
    });
    expect(ahead).toEqual({ action: 'rate', rate: 0.95 });
  });

  it('resets rate within 0.3s deadband for HTML5/HLS', () => {
    expect(
      decideDriftCorrection({
        sourceKind: 'html5',
        targetSec: 10.2,
        actualSec: 10.0,
        nominalRate: 1,
        lastForcedSeekMs: 0,
        nowMs: 10_000,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'reset_rate', rate: 1 });
  });

  it('seeks when drift > 2s for HTML5/VK or > 1.5s for YouTube/Rutube, respecting 3s cooldown', () => {
    expect(
      decideDriftCorrection({
        sourceKind: 'html5',
        targetSec: 13,
        actualSec: 10,
        nominalRate: 1,
        lastForcedSeekMs: 5_000,
        nowMs: 8_500,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'seek', targetSec: 13 });

    // Cooldown active (only 2s since last seek)
    expect(
      decideDriftCorrection({
        sourceKind: 'html5',
        targetSec: 13,
        actualSec: 10,
        nominalRate: 1,
        lastForcedSeekMs: 5_000,
        nowMs: 7_000,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });

    // YouTube uses 1.5s threshold
    expect(
      decideDriftCorrection({
        sourceKind: 'youtube',
        targetSec: 11.7,
        actualSec: 10,
        nominalRate: 1,
        lastForcedSeekMs: 0,
        nowMs: 5_000,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'seek', targetSec: 11.7 });

    // VK uses 2.0s threshold
    expect(
      decideDriftCorrection({
        sourceKind: 'vk',
        targetSec: 11.7,
        actualSec: 10,
        nominalRate: 1,
        lastForcedSeekMs: 0,
        nowMs: 5_000,
        isPlaying: true,
        isBlocked: false,
      }),
    ).toEqual({ action: 'none' });
  });
});
