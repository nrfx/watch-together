import { describe, expect, it } from 'vitest';
import { EffectiveRateEstimator } from './effectiveRate';

describe('EffectiveRateEstimator', () => {
  it('returns null until the window spans at least minWindowMs (3000ms)', () => {
    const est = new EffectiveRateEstimator({ minWindowMs: 3_000, maxWindowMs: 5_000 });
    expect(est.push(0, 10)).toBeNull();
    expect(est.push(500, 10.5)).toBeNull();
    expect(est.push(1_500, 11.5)).toBeNull();
    expect(est.push(2_500, 12.5)).toBeNull();
    expect(est.getEstimate()).toBeNull();

    const rate = est.push(3_000, 13.0);
    expect(rate).toBe(1);
    expect(est.getWindowSpanMs()).toBe(3_000);
  });

  it('estimates 1.00x, 1.05x, and 0.95x accurately over a 3-5s window', () => {
    for (const expectedRate of [1.0, 1.05, 0.95]) {
      const est = new EffectiveRateEstimator({ minWindowMs: 3_000, maxWindowMs: 5_000 });
      let last: number | null = null;
      for (let tMs = 0; tMs <= 4_500; tMs += 500) {
        last = est.push(tMs, 5 + (tMs / 1_000) * expectedRate);
      }
      expect(last).not.toBeNull();
      expect(last ?? 0).toBeCloseTo(expectedRate, 3);
    }
  });

  it('measures real currentTime stall as 0.00x independently of any requested rate', () => {
    const est = new EffectiveRateEstimator({ minWindowMs: 3_000, maxWindowMs: 5_000 });
    let last: number | null = null;
    for (let tMs = 0; tMs <= 4_000; tMs += 500) {
      last = est.push(tMs, 12.0);
    }
    expect(last).toBe(0);
  });

  it('prunes samples older than maxWindowMs (5000ms) so rate converges to a new speed', () => {
    const est = new EffectiveRateEstimator({ minWindowMs: 3_000, maxWindowMs: 5_000 });
    let mediaSec = 0;
    let tMs = 0;
    for (; tMs <= 5_000; tMs += 500) {
      est.push(tMs, mediaSec);
      mediaSec += 0.5; // 1.00x
    }
    expect(est.getEstimate()).toBeCloseTo(1.0, 3);

    // Switch actual media advancement to 1.05x for 5.5s so all 1.00x points age out.
    for (let step = 0; step < 11; step += 1) {
      tMs += 500;
      mediaSec += 0.5 * 1.05;
      est.push(tMs, mediaSec);
    }
    expect(est.getWindowSpanMs()).toBeLessThanOrEqual(5_000);
    expect(est.getEstimate()).toBeCloseTo(1.05, 3);
  });

  it('resets on backward seek jumps, large forward jumps, and explicit reset()', () => {
    const est = new EffectiveRateEstimator({ minWindowMs: 3_000, maxWindowMs: 5_000 });
    for (let tMs = 0; tMs <= 3_500; tMs += 500) {
      est.push(tMs, tMs / 1_000);
    }
    expect(est.getEstimate()).toBeCloseTo(1.0, 3);

    // Backward seek jump
    expect(est.push(4_000, 2.0)).toBeNull();
    expect(est.getSampleCount()).toBe(1);

    for (let tMs = 4_500; tMs <= 7_500; tMs += 500) {
      est.push(tMs, 2.0 + (tMs - 4_000) / 1_000);
    }
    expect(est.getEstimate()).toBeCloseTo(1.0, 3);

    // Large forward seek jump
    expect(est.push(8_000, 25.0)).toBeNull();
    expect(est.getSampleCount()).toBe(1);

    est.reset();
    expect(est.getEstimate()).toBeNull();
    expect(est.getSampleCount()).toBe(0);
  });

  it('ignores duplicate or non-monotonic timestamps and non-finite inputs', () => {
    const est = new EffectiveRateEstimator({ minWindowMs: 3_000, maxWindowMs: 5_000 });
    est.push(1_000, 0);
    est.push(1_000, 5);
    est.push(900, 2);
    est.push(Number.NaN, 1);
    est.push(2_000, Number.POSITIVE_INFINITY);
    expect(est.getSampleCount()).toBe(1);
    expect(est.getEstimate()).toBeNull();
  });
});
