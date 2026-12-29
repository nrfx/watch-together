import { describe, expect, it } from 'vitest';
import { LeadEstimator } from './leadEstimator';

describe('LeadEstimator', () => {
  it('validates constructor options', () => {
    expect(() => new LeadEstimator({ windowSize: 0 })).toThrow(RangeError);
    expect(() => new LeadEstimator({ windowSize: -2 })).toThrow(RangeError);
    expect(() => new LeadEstimator({ windowSize: 2.5 })).toThrow(RangeError);
    expect(() => new LeadEstimator({ maxLeadSec: 0 })).toThrow(RangeError);
    expect(() => new LeadEstimator({ maxLeadSec: Number.NaN })).toThrow(RangeError);
  });

  it('returns 0 with hasSamples=false until a sample is recorded', () => {
    const est = new LeadEstimator();
    expect(est.hasSamples()).toBe(false);
    expect(est.getSampleCount()).toBe(0);
    expect(est.getLeadSec()).toBe(0);
    expect(est.getSamples()).toEqual([]);
  });

  it('computes rolling median over windowSize=5 and rejects outliers', () => {
    const est = new LeadEstimator({ windowSize: 5 });
    expect(est.record(0.35)).toBe(0.35);
    expect(est.record(0.45)).toBe(0.4);
    expect(est.record(0.38)).toBe(0.38);
    expect(est.record(0.5)).toBe(0.415);
    expect(est.record(0.32)).toBe(0.38);
    expect(est.getSampleCount()).toBe(5);

    // Outlier 1.5s enters, evicting oldest 0.35s; median stays resilient.
    expect(est.record(2.4)).toBe(0.45);
    expect(est.getSamples()).toEqual([0.45, 0.38, 0.5, 0.32, 1.5]);
  });

  it('clamps values to [0, maxLeadSec] and ignores non-finite values', () => {
    const est = new LeadEstimator({ maxLeadSec: 1.5 });
    expect(est.record(-0.25)).toBe(0);
    expect(est.record(Number.NaN)).toBe(0);
    expect(est.record(Number.POSITIVE_INFINITY)).toBe(0);
    expect(est.getSampleCount()).toBe(1);
    expect(est.record(3.0)).toBe(0.75);
    expect(est.getSamples()).toEqual([0, 1.5]);

    est.reset();
    expect(est.hasSamples()).toBe(false);
    expect(est.getLeadSec()).toBe(0);
  });
});
