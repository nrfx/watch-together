import { describe, expect, it } from 'vitest';
import { openSqliteDatabase } from '../db/sqlite.js';
import { runMigrations } from '../db/migrations.js';
import { createInitialRoomState } from '../sync/syncEngine.js';
import { RoomRepository } from './roomRepository.js';

describe('RoomRepository', () => {
  it('creates rooms with id length >= 16 and persists state updates', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db);
    const repo = new RoomRepository(db);

    const initial = createInitialRoomState(1_000_000);
    const room = repo.createRoom({
      maxParticipants: 2,
      passwordHash: null,
      initialState: initial,
      nowMs: 1_000_000,
    });

    expect(room.id.length).toBeGreaterThanOrEqual(16);
    expect(repo.findById(room.id)?.state.seq).toBe(0);

    const next = {
      ...initial,
      seq: 3,
      playing: true,
      anchorPositionSec: 42,
      anchorServerMs: 1_005_000,
    };
    repo.saveState(room.id, next, 1_005_000);

    const loaded = repo.findById(room.id);
    expect(loaded?.state.seq).toBe(3);
    expect(loaded?.state.playing).toBe(true);
    expect(loaded?.state.anchorPositionSec).toBe(42);
    expect(repo.findById('does-not-exist-12345')).toBeNull();

    db.close();
  });
});
