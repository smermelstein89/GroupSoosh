import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));

const FILE_PATTERN = /^(\d{3})_[a-z0-9_-]+\.sql$/;

/**
 * Applies any migrations newer than the database's PRAGMA user_version.
 *
 * Rules:
 * - Files are named NNN_description.sql and numbered 001, 002, ... with no gaps.
 * - Each file runs in its own transaction together with the version bump,
 *   so a failed migration leaves the database exactly as it was.
 * - Never edit a migration that has already run anywhere. Add a new file instead.
 */
export function migrate(db, dir = MIGRATIONS_DIR) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => FILE_PATTERN.test(f))
    .sort();

  files.forEach((file, i) => {
    const number = Number(file.match(FILE_PATTERN)[1]);
    if (number !== i + 1) {
      throw new Error(`Migration numbering problem at ${file}: expected ${String(i + 1).padStart(3, '0')}`);
    }
  });

  const current = db.pragma('user_version', { simple: true });
  const latest = files.length;

  if (current > latest) {
    throw new Error(
      `Database is at schema version ${current}, but this code only knows ${latest} migrations. ` +
        'Refusing to start: deploy the newer code or restore a matching backup.',
    );
  }

  for (const file of files.slice(current)) {
    const version = Number(file.match(FILE_PATTERN)[1]);
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const apply = db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${version}`);
    });
    apply();
  }

  return { from: current, to: latest };
}
