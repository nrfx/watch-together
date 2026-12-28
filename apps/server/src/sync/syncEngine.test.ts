import { describe, expect, it } from 'vitest';
import { computeTargetPosition } from '@watch-together/shared';
import { openSqliteDatabase } from '../db/sqlite.js';
import { runMigrations } from '../db/migrations.js';
import { RoomRepository } from '../rooms/roomRepository.js';
import { RoomManager } from '../rooms/roomManager.js';
import {
  applySyncCommand,
  continueWithoutWaiting,
  createInitialRoomState,
  reconcileWaitingFor,
} from './syncEngine.js';

const testSource = {
  kind: 'html5' as const,
  url: '/test-video.mp4',
  originalInput: '/test-video.mp4',
};

describe('SyncEngine', () => {
  it('increments seq monotonically and rejects stale baseSeq', () => {
    const s0 = createInitialRoomState(1_000);
    const loaded = applySyncCommand(
      s0,
      { type: 'load', baseSeq: 0, source: testSource },
      2_000,
    );
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.state.seq).toBe(1);

    const stale = applySyncCommand(
      loaded.state,
      { type: 'play', baseSeq: 0 },
      3_000,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe('STALE_SEQ');

    const playing = applySyncCommand(
      loaded.state,
      { type: 'play', baseSeq: 1 },
      3_000,
    );
    expect(playing.ok).toBe(true);
    if (!playing.ok) return;
    expect(playing.state.seq).toBe(2);
    expect(playing.state.playing).toBe(true);
    expect(playing.state.anchorServerMs).toBe(3_000);
  });

  it('rejects play/seek/rate before a video source is loaded', () => {
    const s0 = createInitialRoomState(1_000);
    const res = applySyncCommand(s0, { type: 'play', baseSeq: 0 }, 2_000);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('NO_SOURCE');
  });

  it('re-anchors position when waitingFor changes and clears on continueWithoutWaiting', () => {
    const playing = {
      seq: 2,
      source: testSource,
      playing: true,
      anchorPositionSec: 10,
      anchorServerMs: 1_000,
      rate: 1,
      waitingFor: [] as string[],
    };

    // After 5s of playback, position is 15s when partner starts buffering.
    const waitStart = reconcileWaitingFor(playing, ['user-b'], 6_000);
    expect(waitStart.changed).toBe(true);
    expect(waitStart.state.seq).toBe(3);
    expect(waitStart.state.anchorPositionSec).toBeCloseTo(15, 5);
    expect(waitStart.state.waitingFor).toEqual(['user-b']);

    // Idempotent call with same waitingFor does not bump seq.
    const unchanged = reconcileWaitingFor(waitStart.state, ['user-b'], 10_000);
    expect(unchanged.changed).toBe(false);
    expect(unchanged.state.seq).toBe(3);

    // 20s later while waiting, position must still be frozen at 15s.
    expect(computeTargetPosition(waitStart.state, 26_000)).toBeCloseTo(15, 5);

    // Continuing without waiting re-anchors at 15s at t=26_000.
    const resumed = continueWithoutWaiting(waitStart.state, 26_000);
    expect(resumed.changed).toBe(true);
    expect(resumed.state.seq).toBe(4);
    expect(resumed.state.waitingFor).toEqual([]);
    expect(resumed.state.anchorPositionSec).toBeCloseTo(15, 5);
    expect(computeTargetPosition(resumed.state, 29_000)).toBeCloseTo(18, 5);
  });

  it('enforces maxParticipants and releases waitingFor on disconnect', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db);
    const repo = new RoomRepository(db);
    const manager = new RoomManager(repo);
    const room = repo.createRoom({
      maxParticipants: 2,
      passwordHash: null,
      initialState: createInitialRoomState(1_000),
      nowMs: 1_000,
    });

    const a = manager.joinRoom({
      roomId: room.id,
      socketId: 'sock-a',
      clientId: 'client-aaa1',
      name: 'Алиса',
      avatar: '🦊',
      nowMs: 1_000,
    });
    const b = manager.joinRoom({
      roomId: room.id,
      socketId: 'sock-b',
      clientId: 'client-bbb2',
      name: 'Боб',
      avatar: '🐼',
      nowMs: 1_100,
    });
    const c = manager.joinRoom({
      roomId: room.id,
      socketId: 'sock-c',
      clientId: 'client-ccc3',
      name: 'Третий',
      avatar: '🐱',
      nowMs: 1_200,
    });

    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.code).toBe('ROOM_FULL');

    manager.executeCommand(room.id, { type: 'load', baseSeq: 0, source: testSource }, 2_000);
    manager.executeCommand(room.id, { type: 'play', baseSeq: 1 }, 2_000);
    const held = manager.setWaitingReason(room.id, 'client-bbb2', 'buffering', true, 5_000);
    expect(held.stateChanged).toBe(true);
    expect(held.state?.waitingFor).toEqual(['client-bbb2']);
    expect(held.state?.anchorPositionSec).toBeCloseTo(3, 5);

    const left = manager.leaveSocket(room.id, 'client-bbb2', 'sock-b', 10_000);
    expect(left.stateChanged).toBe(true);
    expect(left.state?.waitingFor).toEqual([]);
    expect(left.participants.find((p) => p.id === 'client-bbb2')?.status).toBe('disconnected');

    db.close();
  });
});
