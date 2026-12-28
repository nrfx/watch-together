import { randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { RoomState } from '@watch-together/shared';

export type StoredRoom = {
  id: string;
  passwordHash: string | null;
  maxParticipants: number;
  state: RoomState;
  createdAtMs: number;
  updatedAtMs: number;
};

type RoomRow = {
  id: string;
  password_hash: string | null;
  max_participants: number;
  state_json: string;
  created_at_ms: number;
  updated_at_ms: number;
};

export function generateRoomId(): string {
  // 12 random bytes encoded as base64url produce exactly 16 URL-safe characters.
  return randomBytes(12).toString('base64url');
}

export class RoomRepository {
  readonly #insertStmt: Database.Statement;
  readonly #findByIdStmt: Database.Statement;
  readonly #updateStateStmt: Database.Statement;

  constructor(private readonly db: Database.Database) {
    this.#insertStmt = this.db.prepare(`
      INSERT INTO rooms (id, password_hash, max_participants, state_json, created_at_ms, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    this.#findByIdStmt = this.db.prepare(`
      SELECT id, password_hash, max_participants, state_json, created_at_ms, updated_at_ms
      FROM rooms
      WHERE id = ?
    `);
    this.#updateStateStmt = this.db.prepare(`
      UPDATE rooms
      SET state_json = ?, updated_at_ms = ?
      WHERE id = ?
    `);
  }

  createRoom(params: {
    maxParticipants: number;
    passwordHash: string | null;
    initialState: RoomState;
    nowMs?: number;
  }): StoredRoom {
    const nowMs = params.nowMs ?? Date.now();
    const id = generateRoomId();
    const stateJson = JSON.stringify(params.initialState);

    this.#insertStmt.run(
      id,
      params.passwordHash,
      params.maxParticipants,
      stateJson,
      nowMs,
      nowMs,
    );

    return {
      id,
      passwordHash: params.passwordHash,
      maxParticipants: params.maxParticipants,
      state: params.initialState,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };
  }

  findById(roomId: string): StoredRoom | null {
    const row = this.#findByIdStmt.get(roomId) as RoomRow | undefined;
    if (!row) return null;

    return {
      id: row.id,
      passwordHash: row.password_hash,
      maxParticipants: row.max_participants,
      state: JSON.parse(row.state_json) as RoomState,
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
    };
  }

  saveState(roomId: string, state: RoomState, nowMs: number = Date.now()): void {
    this.#updateStateStmt.run(JSON.stringify(state), nowMs, roomId);
  }
}
