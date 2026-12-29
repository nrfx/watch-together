import type Database from 'better-sqlite3';

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      password_hash TEXT,
      max_participants INTEGER NOT NULL DEFAULT 2,
      state_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      client_msg_id TEXT, sender_id TEXT NOT NULL, sender_name TEXT NOT NULL,
      sender_avatar TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0,
      UNIQUE (room_id, sender_id, client_msg_id)
    );
    CREATE INDEX IF NOT EXISTS messages_room ON messages(room_id, id);
    CREATE TABLE IF NOT EXISTS custom_stickers (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      mime TEXT NOT NULL, content BLOB NOT NULL, created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS stickers_room ON custom_stickers(room_id, created_at_ms);
  `);
}
