// These tests prove the database itself enforces the rules the plan relies on,
// independent of any application code.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedOuting, insertOrder, insertOrderItem } from './helpers/db.js';
import { migrate } from '../src/db/migrate.js';

test('migrations apply, foreign keys are on, schema is v3', () => {
  const db = makeDb();
  assert.equal(db.pragma('user_version', { simple: true }), 3);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);

  const tables = db
    .prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name`)
    .all()
    .map((r) => r.name);
  assert.deepEqual(tables, [
    'menu_categories',
    'menu_items',
    'menus',
    'order_items',
    'orders',
    'outing_categories',
    'outing_items',
    'outings',
    'participants',
    'restaurants',
    'rounds',
    'settings',
  ]);
  db.close();
});

test('running migrations again changes nothing', () => {
  const db = makeDb();
  assert.deepEqual(migrate(db), { from: 3, to: 3 });
  db.close();
});

test('refuses to run against a database newer than the code', () => {
  const db = makeDb();
  db.pragma('user_version = 99');
  assert.throws(() => migrate(db), /schema version 99/);
  db.close();
});

test('quantity must be a whole number from 1 to 99', () => {
  const db = makeDb();
  const o = seedOuting(db);
  const orderId = insertOrder(db, o);
  const base = { orderId, outingId: o.outingId, itemId: o.salmonId };

  assert.throws(() => insertOrderItem(db, { ...base, quantity: 0 }), /CHECK/);
  assert.throws(() => insertOrderItem(db, { ...base, quantity: 100 }), /CHECK/);
  assert.throws(() => insertOrderItem(db, { ...base, quantity: 2.5 }));
  assert.throws(() => insertOrderItem(db, { ...base, quantity: 'two' }));
  insertOrderItem(db, { ...base, quantity: 3 });
  db.close();
});

test('an order cannot include an item from a different outing', () => {
  const db = makeDb();
  const a = seedOuting(db, { roomCode: 'AAAAAA' });
  const b = seedOuting(db, { roomCode: 'BBBBBB' });
  const orderId = insertOrder(db, a);

  // Pretend the order belongs to outing A but uses outing B's item.
  assert.throws(
    () => insertOrderItem(db, { orderId, outingId: a.outingId, itemId: b.salmonId, quantity: 1 }),
    /FOREIGN KEY/,
  );
  // Or lie about the outing: the order row itself belongs to A.
  assert.throws(
    () => insertOrderItem(db, { orderId, outingId: b.outingId, itemId: b.salmonId, quantity: 1 }),
    /FOREIGN KEY/,
  );
  db.close();
});

test('a participant cannot order in another outing’s round', () => {
  const db = makeDb();
  const a = seedOuting(db, { roomCode: 'AAAAAA' });
  const b = seedOuting(db, { roomCode: 'BBBBBB' });
  assert.throws(
    () => insertOrder(db, { outingId: a.outingId, roundId: b.roundId, participantId: a.participantId }),
    /FOREIGN KEY/,
  );
  db.close();
});

test('one order per participant per round', () => {
  const db = makeDb();
  const o = seedOuting(db);
  insertOrder(db, o);
  assert.throws(() => insertOrder(db, o), /UNIQUE/);
  db.close();
});

test('an ordered item cannot be deleted, but the whole outing can', () => {
  const db = makeDb();
  const o = seedOuting(db);
  const orderId = insertOrder(db, o);
  insertOrderItem(db, { orderId, outingId: o.outingId, itemId: o.salmonId, quantity: 2 });

  assert.throws(() => db.prepare('DELETE FROM outing_items WHERE id = ?').run(o.salmonId), /FOREIGN KEY/);
  // An item nobody ordered can be deleted.
  db.prepare('DELETE FROM outing_items WHERE id = ?').run(o.tunaId);

  db.prepare('DELETE FROM outings WHERE id = ?').run(o.outingId);
  for (const table of ['outing_items', 'orders', 'order_items', 'participants', 'rounds']) {
    assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0, table);
  }
  db.close();
});

test('only one open round per outing', () => {
  const db = makeDb();
  const o = seedOuting(db);
  assert.throws(() => db.prepare('INSERT INTO rounds (outing_id, number) VALUES (?, 2)').run(o.outingId), /UNIQUE/);

  db.prepare(`UPDATE rounds SET status = 'locked', locked_at = '2026-11-28T00:00:00.000Z' WHERE id = ?`).run(o.roundId);
  db.prepare('INSERT INTO rounds (outing_id, number) VALUES (?, 2)').run(o.outingId);
  db.close();
});

test('a locked round must have a lock time', () => {
  const db = makeDb();
  const o = seedOuting(db);
  assert.throws(() => db.prepare(`UPDATE rounds SET status = 'locked' WHERE id = ?`).run(o.roundId), /CHECK/);
  db.close();
});

test('display names are unique per outing, ignoring case, until someone is removed', () => {
  const db = makeDb();
  const o = seedOuting(db); // has "Scott"
  const add = db.prepare('INSERT INTO participants (outing_id, display_name, token_hash) VALUES (?, ?, ?)');

  assert.throws(() => add.run(o.outingId, 'SCOTT', 'h-dup'), /UNIQUE/);
  db.prepare(`UPDATE participants SET removed_at = '2026-11-28T00:00:00.000Z' WHERE id = ?`).run(o.participantId);
  add.run(o.outingId, 'scott', 'h-new');

  // The same name in a different outing is fine.
  const other = seedOuting(db, { roomCode: 'ZZZZZZ' });
  add.run(other.outingId, 'Mike', 'h-mike1');
  add.run(o.outingId, 'Mike', 'h-mike2');
  db.close();
});

test('at most one host per outing', () => {
  const db = makeDb();
  const o = seedOuting(db);
  const add = db.prepare('INSERT INTO participants (outing_id, display_name, token_hash, is_host) VALUES (?, ?, ?, 1)');
  add.run(o.outingId, 'Host', 'h-host1');
  assert.throws(() => add.run(o.outingId, 'Host2', 'h-host2'), /UNIQUE/);
  db.close();
});

test('room codes are unique among active outings only', () => {
  const db = makeDb();
  seedOuting(db, { roomCode: 'K7HQ2M', status: 'complete' });
  seedOuting(db, { roomCode: 'K7HQ2M' }); // reuse after the old one completed
  assert.throws(() => seedOuting(db, { roomCode: 'K7HQ2M' }), /UNIQUE/);
  assert.throws(() => seedOuting(db, { roomCode: 'abc123' }), /CHECK/);
  assert.throws(() => seedOuting(db, { roomCode: 'ABC12' }), /CHECK/);
  db.close();
});

test('a menu item cannot point at another menu’s category', () => {
  const db = makeDb();
  const r = db.prepare(`INSERT INTO restaurants (name) VALUES ('Sushi Place')`).run().lastInsertRowid;
  const m1 = db.prepare('INSERT INTO menus (restaurant_id) VALUES (?)').run(r).lastInsertRowid;
  const m2 = db.prepare('INSERT INTO menus (restaurant_id) VALUES (?)').run(r).lastInsertRowid;
  const c2 = db
    .prepare(`INSERT INTO menu_categories (menu_id, name, sort_order) VALUES (?, 'Sushi', 1)`)
    .run(m2).lastInsertRowid;

  assert.throws(
    () =>
      db
        .prepare(`INSERT INTO menu_items (menu_id, category_id, name, sort_order) VALUES (?, ?, 'Salmon', 1)`)
        .run(m1, c2),
    /FOREIGN KEY/,
  );
  db.close();
});
