export type EffectiveRateEstimatorOptions = {
  minWindowMs?: number;
  maxWindowMs?: number;
};

type RatePoint = {
  perfNowMs: number;
  currentTimeSec: number;
};

export class EffectiveRateEstimator {
  readonly #minWindowMs: number;
  readonly #maxWindowMs: number;
  #points: RatePoint[] = [];
  #lastEstimate: number | null = null;

  constructor(options: EffectiveRateEstimatorOptions = {}) {
    this.#minWindowMs = options.minWindowMs ?? 3_000;
    this.#maxWindowMs = options.maxWindowMs ?? 5_000;
  }

  push(perfNowMs: number, currentTimeSec: number): number | null {
    if (!Number.isFinite(perfNowMs) || !Number.isFinite(currentTimeSec)) {
      return this.#lastEstimate;
    }

    const last = this.#points[this.#points.length - 1];
    if (last) {
      if (perfNowMs <= last.perfNowMs) {
        return this.#lastEstimate;
      }

      const wallDeltaSec = (perfNowMs - last.perfNowMs) / 1_000;
      const mediaDelta = currentTimeSec - last.currentTimeSec;
      // Reset window on backward jumps or implausibly large forward jumps (seek/source switch/loop).
      if (mediaDelta < -0.05 || mediaDelta > Math.max(2.0, wallDeltaSec * 4)) {
        this.#points = [{ perfNowMs, currentTimeSec }];
        this.#lastEstimate = null;
        return null;
      }
    }

    this.#points.push({ perfNowMs, currentTimeSec });

    while (this.#points.length > 0) {
      const oldest = this.#points[0];
      if (oldest && perfNowMs - oldest.perfNowMs > this.#maxWindowMs) {
        this.#points.shift();
      } else {
        break;
      }
    }

    const first = this.#points[0];
    const newest = this.#points[this.#points.length - 1];
    if (!first || !newest || this.#points.length < 2) {
      this.#lastEstimate = null;
      return null;
    }

    const spanMs = newest.perfNowMs - first.perfNowMs;
    if (spanMs < this.#minWindowMs) {
      this.#lastEstimate = null;
      return null;
    }

    // Ordinary least squares slope of currentTimeSec over elapsed seconds in the sliding window.
    const n = this.#points.length;
    let sumX = 0;
    let sumY = 0;
    for (const point of this.#points) {
      sumX += (point.perfNowMs - first.perfNowMs) / 1_000;
      sumY += point.currentTimeSec;
    }
    const xMean = sumX / n;
    const yMean = sumY / n;

    let num = 0;
    let den = 0;
    for (const point of this.#points) {
      const dx = (point.perfNowMs - first.perfNowMs) / 1_000 - xMean;
      const dy = point.currentTimeSec - yMean;
      num += dx * dy;
      den += dx * dx;
    }

    if (den <= 0) {
      this.#lastEstimate = null;
      return null;
    }

    this.#lastEstimate = Number((num / den).toFixed(4));
    return this.#lastEstimate;
  }

  reset(): void {
    this.#points = [];
    this.#lastEstimate = null;
  }

  getEstimate(): number | null {
    return this.#lastEstimate;
  }

  getWindowSpanMs(): number {
    const first = this.#points[0];
    const last = this.#points[this.#points.length - 1];
    if (!first || !last) return 0;
    return Math.max(0, last.perfNowMs - first.perfNowMs);
  }

  getSampleCount(): number {
    return this.#points.length;
  }
}
