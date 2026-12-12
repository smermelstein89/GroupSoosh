// M4: ordering. The first tests are the milestone's "done when" checks
// (the draft half of "closing and reopening the tab" is checked in the browser).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';
import { makeClient } from './helpers/client.js';

let srv;
before(async () => {
  srv = await startTestServer();
});
after(async () => {
  await srv.close();
});

const phone = () => makeClient(srv.baseUrl);
let n = 0;

/** An outing with a small menu, plus a guest who has joined. */
async function setup(menuText = 'Sashimi:\nSalmon | 1 piece\nTuna | 1 piece\nRolls:\nCalifornia | 1 roll\nSpider | 1 roll') {
  const host = phone();
  const created = await host.post('/api/outings', {
    name: 'Dinner',
    restaurantName: `Order Test ${++n}`,
    hostName: 'Host',
    menuText,
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { publicId, roomCode } = created.data;
  const guest = phone();
  assert.equal((await guest.post(`/api/join/${roomCode}`, { displayName: 'Guest' })).status, 201);
  const menu = (await host.get(`/api/outings/${publicId}/menu`)).data;
  const item = Object.fromEntries(menu.categories.flatMap((c) => c.items).map((i) => [i.name, i.id]));
  const mine = (await guest.get(`/api/outings/${publicId}/my-order`)).data;
  return { host, guest, publicId, roomCode, item, roundId: mine.round.id };
}

const submit = (client, publicId, items, extra = {}) =>
  client.raw('PUT', `/api/outings/${publicId}/my-order`, { json: { items, ...extra } });
const myOrder = async (client, publicId) => (await client.get(`/api/outings/${publicId}/my-order`)).data;
const simple = (order) => order?.items.map((i) => [i.itemId, i.quantity]);

// --- Done-when checks -------------------------------------------------------------

test('done when: a submission is kept and comes back on a reload', async () => {
  const { guest, publicId, item, roundId } = await setup();
  const res = await submit(guest, publicId, [
    { itemId: item.Salmon, quantity: 4 },
    { itemId: item.Spider, quantity: 1 },
  ], { roundId });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.order.revision, 1);

  const again = await myOrder(guest, publicId);
  assert.deepEqual(again.round, { id: roundId, number: 1, status: 'open', lockedAt: null });
  assert.deepEqual(simple(again.order), [[item.Salmon, 4], [item.Spider, 1]]);
  assert.match(again.order.submittedAt, /^\d{4}-\d\d-\d\dT/);
});

test('done when: a quantity of 100 is rejected (and 0, negatives, fractions, text)', async () => {
  const { guest, publicId, item } = await setup();
  for (const quantity of [100, 0, -1, 1.5, '2', null]) {
    const res = await submit(guest, publicId, [{ itemId: item.Salmon, quantity }]);
    assert.equal(res.status, 400, `quantity ${quantity}`);
    assert.equal(res.data.field, 'items');
  }
  assert.equal((await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 99 }])).status, 200);
  assert.equal((await myOrder(guest, publicId)).order.revision, 1, 'only the valid submit saved');
});

test("done when: nobody can change another person's order", async () => {
  const { host, guest, publicId, item } = await setup();
  assert.equal((await submit(host, publicId, [{ itemId: item.Tuna, quantity: 2 }])).status, 200);
  const hostId = (await host.get(`/api/outings/${publicId}`)).data.me.participantId;

  // The guest names the host in the body: it's ignored, and only the guest's own order changes.
  const res = await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 9 }], { participantId: hostId });
  assert.equal(res.status, 200);
  assert.deepEqual(simple((await myOrder(host, publicId)).order), [[item.Tuna, 2]]);
  assert.deepEqual(simple((await myOrder(guest, publicId)).order), [[item.Salmon, 9]]);

  // And a stranger can't submit at all.
  assert.equal((await submit(phone(), publicId, [{ itemId: item.Tuna, quantity: 1 }])).status, 401);
});

test("done when: another outing's item is rejected and nothing is saved", async () => {
  const a = await setup();
  const b = await setup('Sushi:\nEel | 1 piece');
  assert.equal((await submit(a.guest, a.publicId, [{ itemId: a.item.Salmon, quantity: 2 }])).status, 200);

  const res = await submit(a.guest, a.publicId, [
    { itemId: a.item.Tuna, quantity: 1 },
    { itemId: b.item.Eel, quantity: 1 },
  ]);
  assert.equal(res.status, 400);
  assert.equal(res.data.field, 'items');
  // The earlier submission is untouched: no half-saved order.
  const order = (await myOrder(a.guest, a.publicId)).order;
  assert.deepEqual(simple(order), [[a.item.Salmon, 2]]);
  assert.equal(order.revision, 1);
});

// --- Submit rules ----------------------------------------------------------------

test('submit replaces the whole order, never merges; empty means nothing this round', async () => {
  const { guest, host, publicId, item } = await setup();
  await submit(guest, publicId, [
    { itemId: item.Salmon, quantity: 2 },
    { itemId: item.Tuna, quantity: 1 },
  ]);
  await submit(guest, publicId, [{ itemId: item.California, quantity: 3 }]);
  let order = (await myOrder(guest, publicId)).order;
  assert.deepEqual(simple(order), [[item.California, 3]]);
  assert.equal(order.revision, 2);

  assert.equal((await submit(guest, publicId, [])).status, 200);
  order = (await myOrder(guest, publicId)).order;
  assert.deepEqual(order.items, []);
  assert.equal(order.revision, 3);

  const people = (await host.get(`/api/outings/${publicId}/host`)).data.participants;
  const g = people.find((p) => p.displayName === 'Guest');
  assert.equal(g.status, 'submitted');
  assert.equal(g.quantity, 0);
});

test('items come back in menu order whatever order they were sent in', async () => {
  const { guest, publicId, item } = await setup();
  await submit(guest, publicId, [
    { itemId: item.Spider, quantity: 1 },
    { itemId: item.Salmon, quantity: 1 },
    { itemId: item.California, quantity: 1 },
  ]);
  assert.deepEqual(
    simple((await myOrder(guest, publicId)).order).map(([id]) => id),
    [item.Salmon, item.California, item.Spider],
  );
});

test('before submitting there is no order; the host sees joined, then submitted', async () => {
  const { host, guest, publicId, item } = await setup();
  assert.equal((await myOrder(guest, publicId)).order, null);
  let g = (await host.get(`/api/outings/${publicId}/host`)).data.participants.find((p) => p.displayName === 'Guest');
  assert.equal(g.status, 'joined');

  const v0 = (await host.get(`/api/outings/${publicId}`)).data.outing.version;
  await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 3 }, { itemId: item.Tuna, quantity: 2 }]);
  g = (await host.get(`/api/outings/${publicId}/host`)).data.participants.find((p) => p.displayName === 'Guest');
  assert.equal(g.status, 'submitted');
  assert.equal(g.quantity, 5);
  assert.ok((await host.get(`/api/outings/${publicId}`)).data.outing.version > v0, 'version goes up');
});

test('malformed orders are rejected', async () => {
  const { guest, publicId, item } = await setup();
  const bad = [
    { items: 'salmon' },
    {},
    { items: [{ itemId: item.Salmon, quantity: 1 }, { itemId: item.Salmon, quantity: 2 }] },
    { items: [{ itemId: 'x', quantity: 1 }] },
    { items: [{ itemId: 999999, quantity: 1 }] },
    { items: [{ itemId: item.Salmon, quantity: 1 }], roundId: 'one' },
  ];
  for (const body of bad) {
    const res = await guest.raw('PUT', `/api/outings/${publicId}/my-order`, { json: body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal((await myOrder(guest, publicId)).order, null);
});

test('sold-out items: can stay at or go below what was submitted, but not be added or raised', async () => {
  const { host, guest, publicId, item } = await setup();
  await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 3 }]);
  await host.raw('PATCH', `/api/outings/${publicId}/host/menu/items/${item.Salmon}`, { json: { isAvailable: false } });
  await host.raw('PATCH', `/api/outings/${publicId}/host/menu/items/${item.Tuna}`, { json: { isAvailable: false } });

  const added = await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 3 }, { itemId: item.Tuna, quantity: 1 }]);
  assert.equal(added.status, 409);
  assert.equal(added.data.error, 'sold_out');
  assert.match(added.data.message, /Tuna/);
  assert.equal((await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 4 }])).status, 409);

  assert.equal((await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 3 }, { itemId: item.Spider, quantity: 1 }])).status, 200);
  assert.equal((await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 1 }])).status, 200);
  assert.deepEqual(simple((await myOrder(guest, publicId)).order), [[item.Salmon, 1]]);
});

test('a locked round refuses submissions, and a stale round id is refused', async () => {
  const { guest, publicId, item, roundId } = await setup();
  assert.equal((await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 1 }], { roundId: roundId + 1000 })).status, 409);

  // Locking arrives in M6; set it directly.
  srv.db.prepare("UPDATE rounds SET status = 'locked', locked_at = ? WHERE id = ?").run(new Date().toISOString(), roundId);
  const res = await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 1 }], { roundId });
  assert.equal(res.status, 409);
  assert.equal(res.data.error, 'round_locked');
  assert.equal((await myOrder(guest, publicId)).round.status, 'locked');
});

test('the host orders like everyone else', async () => {
  const { host, publicId, item } = await setup();
  assert.equal((await submit(host, publicId, [{ itemId: item.Spider, quantity: 2 }])).status, 200);
  const people = (await host.get(`/api/outings/${publicId}/host`)).data.participants;
  assert.equal(people.find((p) => p.isHost).status, 'submitted');
});
