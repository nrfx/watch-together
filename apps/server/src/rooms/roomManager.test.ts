import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { runMigrations } from '../db/migrations.js';
import { openSqliteDatabase } from '../db/sqlite.js';
import { createInitialRoomState } from '../sync/syncEngine.js';
import { RoomManager } from './roomManager.js';
import { RoomRepository } from './roomRepository.js';

const testSource = {
  kind: 'html5' as const,
  url: '/test-video.mp4',
  originalInput: '/test-video.mp4',
};

describe('RoomManager empty-room, shutdown, and DB-load pause guarantees', () => {
  it('removes departed clients only when their last tab disconnects', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db);
    const repo = new RoomRepository(db);
    const manager = new RoomManager(repo);
    const room = repo.createRoom({
      maxParticipants: 2, passwordHash: null, initialState: createInitialRoomState(0), nowMs: 0,
    });
    for (let n = 0; n < 4; n++) {
      const guest = { roomId: room.id, clientId: 'guest-' + n, name: 'Зритель', avatar: '🦊' };
      manager.joinRoom({ ...guest, socketId: 'tab1' });
      manager.joinRoom({ ...guest, socketId: 'tab2' });
      expect(manager.leaveSocket(room.id, guest.clientId, 'tab1').participants).toHaveLength(1);
      expect(manager.leaveSocket(room.id, guest.clientId, 'tab2').participants).toEqual([]);
      expect(manager.getParticipants(room.id)).toEqual([]);
    }
    db.close();
  });

  it('pauses room and preserves current position when the last participant disconnects', () => {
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

    manager.joinRoom({
      roomId: room.id,
      socketId: 'sock-a',
      clientId: 'client-aaa1',
      name: 'Алиса',
      avatar: '🦊',
      nowMs: 1_000,
    });
    manager.joinRoom({
      roomId: room.id,
      socketId: 'sock-b',
      clientId: 'client-bbb2',
      name: 'Боб',
      avatar: '🐼',
      nowMs: 1_000,
    });

    manager.executeCommand(room.id, { type: 'load', baseSeq: 0, source: testSource }, 1_000);
    manager.executeCommand(room.id, { type: 'play', baseSeq: 1, positionSec: 10 }, 1_000);

    // B leaves at t=4_000: A is still in the room, so playback continues.
    const afterB = manager.leaveSocket(room.id, 'client-bbb2', 'sock-b', 4_000);
    expect(afterB.state?.playing).toBe(true);

    // A (last participant) leaves at t=7_000: room must pause at 16s (10 + 6).
    const afterA = manager.leaveSocket(room.id, 'client-aaa1', 'sock-a', 7_000);
    expect(afterA.stateChanged).toBe(true);
    expect(afterA.state?.playing).toBe(false);
    expect(afterA.state?.anchorPositionSec).toBeCloseTo(16, 5);
    expect(afterA.state?.anchorServerMs).toBe(7_000);
    expect(afterA.state?.waitingFor).toEqual([]);

    const persisted = repo.findById(room.id);
    expect(persisted?.state.playing).toBe(false);
    expect(persisted?.state.anchorPositionSec).toBeCloseTo(16, 5);
    expect(persisted?.state.waitingFor).toEqual([]);

    db.close();
  });

  it('preserves frozen waiting position when the last waiting participant disconnects', () => {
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

    manager.joinRoom({
      roomId: room.id,
      socketId: 'sock-a',
      clientId: 'client-aaa1',
      name: 'Алиса',
      avatar: '🦊',
      nowMs: 1_000,
    });

    manager.executeCommand(room.id, { type: 'load', baseSeq: 0, source: testSource }, 1_000);
    manager.executeCommand(room.id, { type: 'play', baseSeq: 1, positionSec: 5 }, 1_000);
    manager.setWaitingReason(room.id, 'client-aaa1', 'buffering', true, 4_000);

    // Waiting started at 4_000 (position frozen at 8s). Disconnecting at 20_000 must stay at 8s.
    const afterA = manager.leaveSocket(room.id, 'client-aaa1', 'sock-a', 20_000);
    expect(afterA.stateChanged).toBe(true);
    expect(afterA.state?.playing).toBe(false);
    expect(afterA.state?.anchorPositionSec).toBeCloseTo(8, 5);
    expect(afterA.state?.waitingFor).toEqual([]);

    db.close();
  });

  it('pauses all active rooms with current position on pauseAllRooms and on server close', async () => {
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

    manager.executeCommand(room.id, { type: 'load', baseSeq: 0, source: testSource }, 1_000);
    manager.executeCommand(room.id, { type: 'play', baseSeq: 1, positionSec: 5 }, 1_000);

    manager.pauseAllRooms(6_000);

    const persisted = repo.findById(room.id);
    expect(persisted?.state.playing).toBe(false);
    expect(persisted?.state.anchorPositionSec).toBeCloseTo(10, 5);
    expect(persisted?.state.anchorServerMs).toBe(6_000);
    expect(persisted?.state.waitingFor).toEqual([]);
    db.close();

    // Full buildApp shutdown check with real SQLite file
    const tempDbPath = `/tmp/wt-shutdown-test-${Date.now()}.sqlite`;
    try {
      const app = await buildApp({
        host: '127.0.0.1',
        port: 0,
        sqlitePath: tempDbPath,
        corsOrigin: undefined,
        maxParticipantsDefault: 2,
        webDistDir: '/tmp/nonexistent-web-dist',
      });
      const r = app.repository.createRoom({
        maxParticipants: 2,
        passwordHash: null,
        initialState: createInitialRoomState(Date.now()),
      });
      app.manager.executeCommand(r.id, { type: 'load', baseSeq: 0, source: testSource });
      app.manager.executeCommand(r.id, { type: 'play', baseSeq: 1, positionSec: 12 });
      expect(app.manager.getState(r.id)?.playing).toBe(true);

      await app.fastify.close();

      const verifyDb = openSqliteDatabase(tempDbPath);
      const verifyRepo = new RoomRepository(verifyDb);
      const afterShutdown = verifyRepo.findById(r.id);
      expect(afterShutdown?.state.playing).toBe(false);
      expect(afterShutdown?.state.anchorPositionSec).toBeGreaterThanOrEqual(12);
      expect(afterShutdown?.state.waitingFor).toEqual([]);
      verifyDb.close();
    } finally {
      for (const suffix of ['', '-shm', '-wal']) {
        fs.rmSync(`${tempDbPath}${suffix}`, { force: true });
      }
    }
  });

  it('normalizes rooms loaded from SQLite so they are never in playing state', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db);
    const repo = new RoomRepository(db);
    const room = repo.createRoom({
      maxParticipants: 2,
      passwordHash: null,
      initialState: {
        seq: 4,
        source: testSource,
        playing: true,
        anchorPositionSec: 25,
        anchorServerMs: 1_000,
        rate: 1,
        waitingFor: ['ghost-client'],
      },
      nowMs: 1_000,
    });

    const freshManager = new RoomManager(repo);
    const loadedState = freshManager.getState(room.id);
    expect(loadedState?.playing).toBe(false);
    expect(loadedState?.anchorPositionSec).toBe(25);
    expect(loadedState?.waitingFor).toEqual([]);

    const persisted = repo.findById(room.id);
    expect(persisted?.state.playing).toBe(false);
    expect(persisted?.state.waitingFor).toEqual([]);

    db.close();
  });
});
