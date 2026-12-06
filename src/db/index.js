import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { migrate } from './migrate.js';

/**
 * Opens (or creates) the SQLite database, applies connection settings,
 * and brings the schema up to date.
 *
 * Pass ':memory:' for a throwaway database (used by tests).
 */
export function openDatabase(dbPath, { migrationsDir } = {}) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);

  // WAL lets readers (polling phones) and the single writer work at the same time.
  db.pragma('journal_mode = WAL');
  // SQLite ships with foreign keys OFF; every connection must turn them on.
  db.pragma('foreign_keys = ON');
  // Wait up to 5 s for a lock instead of failing immediately.
  db.pragma('busy_timeout = 5000');
  // Safe with WAL; a power cut can lose the last instant of writes, never corrupt the file.
  db.pragma('synchronous = NORMAL');

  migrate(db, migrationsDir);
  return db;
}
