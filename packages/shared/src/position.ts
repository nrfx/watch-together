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

export const manualCountdownMs = 3000;

export function manualTime(state: RoomState, serverNowMs: number) {
  const remaining = state.playing && state.manualAction === 'start'
    ? Math.max(0, Math.min(manualCountdownMs, state.anchorServerMs - serverNowMs))
    : 0;
  return {
    countdown: Math.ceil(remaining / 1000),
    elapsed: computeTargetPosition(state, serverNowMs),
  };
}
