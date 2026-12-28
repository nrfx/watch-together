import {
  computeTargetPosition,
  type RoomState,
  type SyncCommand,
} from '@watch-together/shared';

export type SyncCommandResult =
  | { ok: true; state: RoomState; reason: string }
  | { ok: false; code: 'STALE_SEQ' | 'NO_SOURCE'; message: string };

export function createInitialRoomState(serverNowMs: number): RoomState {
  return {
    seq: 0,
    source: null,
    playing: false,
    anchorPositionSec: 0,
    anchorServerMs: serverNowMs,
    rate: 1,
    waitingFor: [],
  };
}

export function applySyncCommand(
  state: RoomState,
  command: SyncCommand,
  serverNowMs: number,
): SyncCommandResult {
  if (command.baseSeq !== state.seq) {
    return {
      ok: false,
      code: 'STALE_SEQ',
      message: 'Состояние комнаты успело обновиться, команда отклонена.',
    };
  }

  if (command.type === 'load') {
    const startSec = Math.max(0, command.source.startSec ?? 0);
    return {
      ok: true,
      reason: 'load',
      state: {
        seq: state.seq + 1,
        source: command.source,
        playing: false,
        anchorPositionSec: startSec,
        anchorServerMs: serverNowMs,
        rate: 1,
        waitingFor: [],
      },
    };
  }

  if (!state.source) {
    return {
      ok: false,
      code: 'NO_SOURCE',
      message: 'Сначала загрузите видео.',
    };
  }

  const currentPos = computeTargetPosition(state, serverNowMs);

  switch (command.type) {
    case 'play': {
      const nextPos =
        command.positionSec !== undefined
          ? Math.max(0, command.positionSec)
          : currentPos;
      return {
        ok: true,
        reason: 'play',
        state: {
          ...state,
          seq: state.seq + 1,
          playing: true,
          anchorPositionSec: nextPos,
          anchorServerMs: serverNowMs,
        },
      };
    }

    case 'pause': {
      const nextPos =
        command.positionSec !== undefined
          ? Math.max(0, command.positionSec)
          : currentPos;
      return {
        ok: true,
        reason: 'pause',
        state: {
          ...state,
          seq: state.seq + 1,
          playing: false,
          anchorPositionSec: nextPos,
          anchorServerMs: serverNowMs,
        },
      };
    }

    case 'seek': {
      return {
        ok: true,
        reason: 'seek',
        state: {
          ...state,
          seq: state.seq + 1,
          anchorPositionSec: Math.max(0, command.positionSec),
          anchorServerMs: serverNowMs,
        },
      };
    }

    case 'rate': {
      return {
        ok: true,
        reason: 'rate',
        state: {
          ...state,
          seq: state.seq + 1,
          rate: command.rate,
          anchorPositionSec: currentPos,
          anchorServerMs: serverNowMs,
        },
      };
    }
  }
}

export function reconcileWaitingFor(
  state: RoomState,
  nextWaitingFor: readonly string[],
  serverNowMs: number,
): { changed: boolean; state: RoomState } {
  const normalized = Array.from(new Set(nextWaitingFor)).sort();
  const same =
    normalized.length === state.waitingFor.length &&
    normalized.every((id, idx) => id === state.waitingFor[idx]);

  if (same) {
    return { changed: false, state };
  }

  // Re-anchor at the exact moment waitingFor changes so elapsed waiting time never drifts playback.
  const frozenPos = computeTargetPosition(state, serverNowMs);
  return {
    changed: true,
    state: {
      ...state,
      seq: state.seq + 1,
      anchorPositionSec: frozenPos,
      anchorServerMs: serverNowMs,
      waitingFor: normalized,
    },
  };
}

export function continueWithoutWaiting(
  state: RoomState,
  serverNowMs: number,
): { changed: boolean; state: RoomState } {
  return reconcileWaitingFor(state, [], serverNowMs);
}
