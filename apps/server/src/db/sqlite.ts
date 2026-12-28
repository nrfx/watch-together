import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export function openSqliteDatabase(sqlitePath: string): Database.Database {
  if (sqlitePath !== ':memory:') {
    const dir = path.dirname(path.resolve(sqlitePath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(sqlitePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}
