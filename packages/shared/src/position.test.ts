import { describe, expect, it } from 'vitest';
import { computeTargetPosition } from './position.js';
import type { RoomState } from './types.js';

const baseState: RoomState = {
  seq: 1,
  source: {
    kind: 'html5',
    url: '/test-video.mp4',
    originalInput: '/test-video.mp4',
  },
  playing: false,
  anchorPositionSec: 12.5,
  anchorServerMs: 1_000_000,
  rate: 1,
  waitingFor: [],
};

describe('computeTargetPosition', () => {
  it('returns anchorPositionSec when paused', () => {
    expect(computeTargetPosition(baseState, 1_010_000)).toBe(12.5);
  });

  it('advances by elapsed seconds times rate when playing with no waitingFor', () => {
    const playing: RoomState = { ...baseState, playing: true, rate: 1.5 };
    expect(computeTargetPosition(playing, 1_004_000)).toBeCloseTo(18.5, 5);
  });

  it('freezes at anchorPositionSec when waitingFor is non-empty', () => {
    const waiting: RoomState = {
      ...baseState,
      playing: true,
      waitingFor: ['client-1'],
    };
    expect(computeTargetPosition(waiting, 1_010_000)).toBe(12.5);
  });

  it('clamps negative results to zero', () => {
    const negative: RoomState = {
      ...baseState,
      playing: true,
      anchorPositionSec: 1,
    };
    expect(computeTargetPosition(negative, 990_000)).toBe(0);
  });
});
