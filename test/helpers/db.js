import { openDatabase } from '../../src/db/index.js';

/** Fresh in-memory database with the full schema applied. */
export function makeDb() {
  return openDatabase(':memory:');
}

let counter = 0;
const uniq = (prefix) => `${prefix}${String(++counter).padStart(6, '0')}`;

/**
 * Inserts a minimal, valid outing: one category, two items, one participant,
 * one open round. Returns the ids.
 */
export function seedOuting(db, { roomCode = 'K7HQ2M', status = 'active' } = {}) {
  const outingId = db
    .prepare(
      `INSERT INTO outings (public_id, room_code, name, restaurant_name, host_token_hash, status, completed_at)
       VALUES (?, ?, 'Friday sushi', 'Sushi Place', ?, ?, ?)`,
    )
    .run(uniq('pub'), roomCode, uniq('hosthash'), status, status === 'complete' ? '2026-11-28T00:00:00.000Z' : null)
    .lastInsertRowid;

  const categoryId = db
    .prepare(`INSERT INTO outing_categories (outing_id, name, sort_order) VALUES (?, 'Sushi', 1)`)
    .run(outingId).lastInsertRowid;

  const insertItem = db.prepare(
    `INSERT INTO outing_items (outing_id, outing_category_id, item_number, name, portion, sort_order)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const salmonId = insertItem.run(outingId, categoryId, '1', 'Salmon', '2 pieces', 1).lastInsertRowid;
  const tunaId = insertItem.run(outingId, categoryId, '2', 'Tuna', '2 pieces', 2).lastInsertRowid;

  const participantId = db
    .prepare(`INSERT INTO participants (outing_id, display_name, token_hash) VALUES (?, 'Scott', ?)`)
    .run(outingId, uniq('ptoken')).lastInsertRowid;

  const roundId = db
    .prepare(`INSERT INTO rounds (outing_id, number) VALUES (?, 1)`)
    .run(outingId).lastInsertRowid;

  return { outingId, categoryId, salmonId, tunaId, participantId, roundId };
}

export function insertOrder(db, { outingId, roundId, participantId }) {
  return db
    .prepare(`INSERT INTO orders (outing_id, round_id, participant_id) VALUES (?, ?, ?)`)
    .run(outingId, roundId, participantId).lastInsertRowid;
}

export function insertOrderItem(db, { orderId, outingId, itemId, quantity }) {
  return db
    .prepare(`INSERT INTO order_items (order_id, outing_id, outing_item_id, quantity) VALUES (?, ?, ?, ?)`)
    .run(orderId, outingId, itemId, quantity);
}
