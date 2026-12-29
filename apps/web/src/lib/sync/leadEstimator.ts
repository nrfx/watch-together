export const DEFAULT_LEAD_WINDOW_SIZE = 5;
export const MAX_LEAD_SEC = 1.5;

export type LeadEstimatorOptions = {
  windowSize?: number;
  maxLeadSec?: number;
};

function round4(value: number): number {
  return Number(value.toFixed(4));
}

export class LeadEstimator {
  readonly #windowSize: number;
  readonly #maxLeadSec: number;
  #samples: number[] = [];

  constructor(options: LeadEstimatorOptions = {}) {
    const windowSize = options.windowSize ?? DEFAULT_LEAD_WINDOW_SIZE;
    if (!Number.isInteger(windowSize) || windowSize <= 0) {
      throw new RangeError('LeadEstimator windowSize must be a positive integer.');
    }
    const maxLeadSec = options.maxLeadSec ?? MAX_LEAD_SEC;
    if (!Number.isFinite(maxLeadSec) || maxLeadSec <= 0) {
      throw new RangeError('LeadEstimator maxLeadSec must be a positive finite number.');
    }
    this.#windowSize = windowSize;
    this.#maxLeadSec = maxLeadSec;
  }

  record(observedLagSec: number): number {
    if (!Number.isFinite(observedLagSec)) {
      return this.getLeadSec();
    }
    const clamped = round4(Math.min(this.#maxLeadSec, Math.max(0, observedLagSec)));
    this.#samples.push(clamped);
    while (this.#samples.length > this.#windowSize) {
      this.#samples.shift();
    }
    return this.getLeadSec();
  }

  hasSamples(): boolean {
    return this.#samples.length > 0;
  }

  getSampleCount(): number {
    return this.#samples.length;
  }

  getSamples(): number[] {
    return [...this.#samples];
  }

  getLeadSec(): number {
    const count = this.#samples.length;
    if (count === 0) return 0;
    const sorted = [...this.#samples].sort((a, b) => a - b);
    const mid = Math.floor(count / 2);
    if (count % 2 === 1) {
      return round4(sorted[mid] ?? 0);
    }
    const left = sorted[mid - 1] ?? 0;
    const right = sorted[mid] ?? 0;
    return round4((left + right) / 2);
  }

  reset(): void {
    this.#samples = [];
  }
}
