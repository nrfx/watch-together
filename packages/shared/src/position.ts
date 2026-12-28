import type { RoomState } from './types.js';

export function computeTargetPosition(
  state: RoomState,
  serverNowMs: number,
): number {
  if (!state.playing || state.waitingFor.length > 0) {
    return Math.max(0, state.anchorPositionSec);
  }
  const elapsedSec = (serverNowMs - state.anchorServerMs) / 1000;
  return Math.max(0, state.anchorPositionSec + elapsedSec * state.rate);
}
