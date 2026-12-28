import type { VideoSourceKind } from '@watch-together/shared';

export type DriftInput = {
  sourceKind: VideoSourceKind;
  targetSec: number;
  actualSec: number;
  nominalRate: number;
  lastForcedSeekMs: number;
  nowMs: number;
  isPlaying: boolean;
  isBlocked: boolean;
};

export type DriftDecision =
  | { action: 'none' }
  | { action: 'rate'; rate: number }
  | { action: 'reset_rate'; rate: number }
  | { action: 'seek'; targetSec: number };

export const SEEK_COOLDOWN_MS = 3_000;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function decideDriftCorrection(input: DriftInput): DriftDecision {
  const {
    sourceKind,
    targetSec,
    actualSec,
    nominalRate,
    lastForcedSeekMs,
    nowMs,
    isPlaying,
    isBlocked,
  } = input;

  if (!isPlaying || isBlocked || sourceKind === 'external') {
    return { action: 'reset_rate', rate: nominalRate };
  }

  const drift = targetSec - actualSec;
  const absDrift = Math.abs(drift);
  const canSeek = nowMs - lastForcedSeekMs >= SEEK_COOLDOWN_MS;

  if (sourceKind === 'html5' || sourceKind === 'hls') {
    if (absDrift > 2.0) {
      if (canSeek) {
        return { action: 'seek', targetSec: Math.max(0, targetSec) };
      }
      return { action: 'none' };
    }
    if (absDrift >= 0.3) {
      const nudge = clamp(drift * 0.1, -0.05, 0.05);
      const minRate = nominalRate * 0.95;
      const maxRate = nominalRate * 1.05;
      const rate = Number(clamp(nominalRate + nudge, minRate, maxRate).toFixed(3));
      return { action: 'rate', rate };
    }
    return { action: 'reset_rate', rate: nominalRate };
  }

  const seekThreshold = sourceKind === 'vk' ? 2.0 : 1.5;
  if (absDrift > seekThreshold && canSeek) {
    return { action: 'seek', targetSec: Math.max(0, targetSec) };
  }

  return { action: 'none' };
}
