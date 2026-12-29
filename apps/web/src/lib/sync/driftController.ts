import type { VideoSourceKind } from '@watch-together/shared';

export const LEAD_MEASURE_DELAY_MS = 1_500;
export const INITIAL_CORRECTION_DRIFT_SEC = 0.25;
export const STEADY_DRIFT_THRESHOLD_SEC = 0.35;
export const STEADY_DRIFT_SUSTAIN_MS = 3_000;
export const STEADY_SEEK_COOLDOWN_MS = 10_000;

export type DriftInput = {
  sourceKind: VideoSourceKind;
  targetSec: number;
  actualSec: number;
  leadSec: number;
  nowMs: number;
  isPlaying: boolean;
  isBlocked: boolean;
};

export type DriftDecision =
  | { action: 'none' }
  | { action: 'seek'; targetSec: number };

export class DriftController {
  #exceededSinceMs: number | null = null;
  #exceededSign: -1 | 0 | 1 = 0;
  #lastSeekMs = Number.NEGATIVE_INFINITY;
  #graceUntilMs = Number.NEGATIVE_INFINITY;

  markAction(nowMs: number, options: { countAsSeek?: boolean } = {}): void {
    this.clearSustained();
    this.#graceUntilMs = Math.max(this.#graceUntilMs, nowMs + LEAD_MEASURE_DELAY_MS);
    if (options.countAsSeek) {
      this.#lastSeekMs = nowMs;
    }
  }

  clearSustained(): void {
    this.#exceededSinceMs = null;
    this.#exceededSign = 0;
  }

  reset(): void {
    this.clearSustained();
    this.#lastSeekMs = Number.NEGATIVE_INFINITY;
    this.#graceUntilMs = Number.NEGATIVE_INFINITY;
  }

  evaluate(input: DriftInput): DriftDecision {
    const {
      sourceKind,
      targetSec,
      actualSec,
      leadSec,
      nowMs,
      isPlaying,
      isBlocked,
    } = input;

    if (!isPlaying || isBlocked || sourceKind === 'external' || nowMs < this.#graceUntilMs) {
      this.clearSustained();
      return { action: 'none' };
    }

    const drift = targetSec - actualSec;
    if (Math.abs(drift) <= STEADY_DRIFT_THRESHOLD_SEC) {
      this.clearSustained();
      return { action: 'none' };
    }

    const sign: -1 | 1 = drift > 0 ? 1 : -1;
    if (this.#exceededSinceMs === null || this.#exceededSign !== sign) {
      this.#exceededSinceMs = nowMs;
      this.#exceededSign = sign;
      return { action: 'none' };
    }

    const sustainedLongEnough = nowMs - this.#exceededSinceMs > STEADY_DRIFT_SUSTAIN_MS;
    const cooldownElapsed = nowMs - this.#lastSeekMs >= STEADY_SEEK_COOLDOWN_MS;
    if (sustainedLongEnough && cooldownElapsed) {
      this.#lastSeekMs = nowMs;
      this.clearSustained();
      this.#graceUntilMs = nowMs + LEAD_MEASURE_DELAY_MS;
      return { action: 'seek', targetSec: Math.max(0, targetSec + leadSec) };
    }

    return { action: 'none' };
  }
}
