// M5: the combined sheet, polling with version and 304, people without a phone,
// and the host changing someone's order. The first test is the milestone's
// "done when" check against the real spreadsheet's hand-tallied totals.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers/server.js';
import { makeClient } from './helpers/client.js';

const MENU = fs.readFileSync(new URL('./fixtures/ayce-sushi-menu.tsv', import.meta.url), 'utf8');
// The spreadsheet's orders, names replaced: Row (1-based menu row), Menu item,
// Table total (the hand tally), then one column per person.
const ORDERS = fs
  .readFileSync(new URL('./fixtures/ayce-sushi-orders.tsv', import.meta.url), 'utf8')
  .trimEnd()
  .split('\n')
  .map((l) => l.split('\t'));

let srv;
before(async () => {
  srv = await startTestServer();
});
after(async () => {
  await srv.close();
});

const phone = () => makeClient(srv.baseUrl);
let n = 0;

async function setup(menuText = 'Sashimi:\nSalmon | 1 piece\nTuna | 1 piece\nRolls:\nCalifornia | 1 roll\nSpider | 1 roll') {
  const host = phone();
  const created = await host.post('/api/outings', { name: 'Dinner', restaurantName: `Sheet Test ${++n}`, hostName: 'Host', menuText });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { publicId, roomCode } = created.data;
  const menu = (await host.get(`/api/outings/${publicId}/menu`)).data;
  const items = menu.categories.flatMap((c) => c.items);
  const item = Object.fromEntries(items.map((i) => [i.name, i.id]));
  const roundId = (await host.get(`/api/outings/${publicId}/my-order`)).data.round.id;
  return { host, publicId, roomCode, items, item, roundId };
}

async function join(roomCode, displayName) {
  const p = phone();
  const res = await p.post(`/api/join/${roomCode}`, { displayName });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return p;
}

const submit = (client, publicId, items, extra = {}) =>
  client.raw('PUT', `/api/outings/${publicId}/my-order`, { json: { items, ...extra } });
const sheet = (client, publicId, since) =>
  client.get(`/api/outings/${publicId}/sheet${since == null ? '' : `?since=${since}`}`);

// --- Done when ----------------------------------------------------------------------

test('done when: seven phones submit the spreadsheet orders and the totals match its hand tally exactly', async () => {
  const { host, publicId, roomCode, items } = await setup(MENU);
  assert.equal(items.length, 121);
  const [header, ...rows] = ORDERS;
  const people = header.slice(3);
  assert.equal(people.length, 7);
  assert.equal(rows.length, 42);

  // The host is the first person; the other six join from their own phones.
  const phones = [host];
  for (const name of people.slice(1)) phones.push(await join(roomCode, name));

  for (const [col, client] of phones.entries()) {
    const order = rows
      .filter((r) => r[3 + col])
      .map((r) => ({ itemId: items[Number(r[0]) - 1].id, quantity: Number(r[3 + col]) }));
    const res = await submit(client, publicId, order);
    assert.equal(res.status, 200, JSON.stringify(res.data));
  }

  const res = await sheet(host, publicId);
  assert.equal(res.status, 200);
  const s = res.data;
  assert.equal(s.summary.submitted, 7);
  assert.equal(s.summary.people, 7);

  // Every menu item, in the restaurant's order; the 42 ordered ones carry the hand-tallied totals.
  assert.deepEqual(s.items.map((i) => i.id), items.map((i) => i.id));
  const ordered = s.items.filter((i) => i.total > 0);
  assert.deepEqual(
    ordered.map((i) => [i.name, i.total]),
    rows.map((r) => [r[1], Number(r[2])]),
  );
  assert.equal(s.summary.orderedItems, 42);
  assert.equal(s.summary.quantity, rows.reduce((t, r) => t + Number(r[2]), 0));

  // By person: each cell matches the spreadsheet's column for that person.
  const idOf = new Map(s.people.map((p, i) => [p.id, i]));
  for (const [k, row] of rows.entries()) {
    const cells = Object.fromEntries(Object.entries(ordered[k].by).map(([pid, q]) => [idOf.get(Number(pid)), q]));
    const expected = Object.fromEntries(people.map((_, col) => [col, Number(row[3 + col] || 0)]).filter(([, q]) => q > 0));
    assert.deepEqual(cells, expected, `row ${row[0]} ${row[1]}`);
  }
  // A person's total is the sum of their column.
  for (const [col, p] of s.people.entries()) {
    assert.equal(p.quantity, rows.reduce((t, r) => t + Number(r[3 + col] || 0), 0));
  }
});

// --- The sheet ----------------------------------------------------------------------------

test('only submitted orders count; resubmitting replaces, never adds', async () => {
  const { host, publicId, roomCode, item } = await setup();
  const guest = await join(roomCode, 'Guest');

  let s = (await sheet(host, publicId)).data;
  assert.equal(s.summary.quantity, 0);
  assert.equal(s.people.find((p) => p.displayName === 'Guest').status, 'joined');

  await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 3 }]);
  await submit(host, publicId, [{ itemId: item.Salmon, quantity: 1 }, { itemId: item.Tuna, quantity: 2 }]);
  await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 2 }]);

  s = (await sheet(host, publicId)).data;
  const row = (name) => s.items.find((i) => i.name === name);
  assert.equal(row('Salmon').total, 3);
  assert.equal(row('Tuna').total, 2);
  assert.equal(row('Spider').total, 0);
  assert.equal(s.summary.quantity, 5);
  assert.equal(s.summary.orderedItems, 2);
  const guestRow = s.people.find((p) => p.displayName === 'Guest');
  assert.equal(guestRow.status, 'submitted');
  assert.equal(guestRow.quantity, 2);
  assert.deepEqual(row('Salmon').by, { [s.people[0].id]: 1, [guestRow.id]: 2 });
});

test('everyone at the table can see the sheet; nobody else can', async () => {
  const { publicId, roomCode, item } = await setup();
  const guest = await join(roomCode, 'Guest');
  await submit(guest, publicId, [{ itemId: item.Tuna, quantity: 1 }]);

  const mine = await sheet(guest, publicId);
  assert.equal(mine.status, 200);
  assert.equal(mine.data.isHost, false);
  assert.equal(mine.data.meId, mine.data.people.find((p) => p.displayName === 'Guest').id);
  assert.equal(mine.data.items.find((i) => i.name === 'Tuna').total, 1);

  assert.equal((await sheet(phone(), publicId)).status, 401);
  assert.equal((await phone().get('/api/outings/nope/sheet')).status, 404);
});

// --- Polling with version and 304 ------------------------------------------------------

test('polling: 304 while nothing changes, the new sheet once anything does', async () => {
  const { host, publicId, roomCode, item } = await setup();
  const first = await sheet(host, publicId);
  const v = first.data.version;

  const same = await sheet(host, publicId, v);
  assert.equal(same.status, 304);
  assert.equal(same.data, '');

  // A join, a submit and a menu edit each change the version.
  const guest = await join(roomCode, 'Guest');
  const afterJoin = await sheet(host, publicId, v);
  assert.equal(afterJoin.status, 200);
  assert.ok(afterJoin.data.version > v);

  await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 1 }]);
  const afterSubmit = await sheet(guest, publicId, afterJoin.data.version);
  assert.equal(afterSubmit.status, 200);
  assert.ok(afterSubmit.data.version > afterJoin.data.version);

  const edit = await host.raw('PATCH', `/api/outings/${publicId}/host/menu/items/${item.Tuna}`, { json: { isAvailable: false } });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  const afterEdit = await sheet(host, publicId, afterSubmit.data.version);
  assert.equal(afterEdit.status, 200);
  assert.equal(afterEdit.data.items.find((i) => i.name === 'Tuna').isAvailable, false);

  // A stale or junk since just gets the full sheet.
  assert.equal((await sheet(host, publicId, 'abc')).status, 200);
  assert.equal((await sheet(host, publicId, -1)).status, 200);
});

test('polling: the menu answers 304 too, so a participant poll costs nothing when idle', async () => {
  const { publicId, roomCode } = await setup();
  const guest = await join(roomCode, 'Guest');
  const menu = (await guest.get(`/api/outings/${publicId}/menu`)).data;
  assert.equal((await guest.get(`/api/outings/${publicId}/menu?since=${menu.version}`)).status, 304);
  await join(roomCode, 'Someone else');
  assert.equal((await guest.get(`/api/outings/${publicId}/menu?since=${menu.version}`)).status, 200);
});

// --- People without a phone ---------------------------------------------------------------

test('the host adds someone without a phone and orders for them', async () => {
  const { host, publicId, roomCode, item, roundId } = await setup();
  const added = await host.post(`/api/outings/${publicId}/host/participants`, { displayName: 'Grandma' });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  assert.equal(added.data.displayName, 'Grandma');
  const id = added.data.id;

  const before = await host.get(`/api/outings/${publicId}/host/participants/${id}/order`);
  assert.equal(before.status, 200);
  assert.deepEqual(before.data.person, { id, displayName: 'Grandma', isHost: false, addedByHost: true });
  assert.equal(before.data.order, null);

  const put = await host.raw('PUT', `/api/outings/${publicId}/host/participants/${id}/order`, {
    json: { roundId, items: [{ itemId: item.California, quantity: 2 }] },
  });
  assert.equal(put.status, 200, JSON.stringify(put.data));

  const s = (await sheet(host, publicId)).data;
  const grandma = s.people.find((p) => p.id === id);
  assert.equal(grandma.addedByHost, true);
  assert.equal(grandma.status, 'submitted');
  assert.equal(s.items.find((i) => i.name === 'California').by[id], 2);

  // Names stay unique, and a later guest can't take that name.
  const dup = await host.post(`/api/outings/${publicId}/host/participants`, { displayName: 'grandma' });
  assert.equal(dup.status, 409);
  const taken = await phone().post(`/api/join/${roomCode}`, { displayName: 'Grandma' });
  assert.equal(taken.status, 409);

  // If Grandma gets a phone after all, the host can make her a rejoin link.
  const link = await host.post(`/api/outings/${publicId}/host/participants/${id}/rejoin-link`, {});
  assert.equal(link.status, 200);
});

// --- The host changing someone's order ------------------------------------------------------

test('the host changes a guest’s order; the guest is told, and their own next submit clears it', async () => {
  const { host, publicId, roomCode, item, roundId } = await setup();
  const guest = await join(roomCode, 'Guest');
  await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 5 }], { roundId });
  const guestId = (await sheet(host, publicId)).data.people.find((p) => p.displayName === 'Guest').id;

  const seen = (await host.get(`/api/outings/${publicId}/host/participants/${guestId}/order`)).data;
  assert.deepEqual(seen.order.items, [{ itemId: item.Salmon, quantity: 5 }]);

  const put = await host.raw('PUT', `/api/outings/${publicId}/host/participants/${guestId}/order`, {
    json: { roundId, items: [{ itemId: item.Salmon, quantity: 2 }] },
  });
  assert.equal(put.status, 200);
  assert.equal(put.data.order.revision, 2);

  let mine = (await guest.get(`/api/outings/${publicId}/my-order`)).data;
  assert.deepEqual(mine.order.items, [{ itemId: item.Salmon, quantity: 2 }]);
  assert.match(mine.order.editedByHostAt, /^\d{4}-/);
  assert.ok((await sheet(host, publicId)).data.people.find((p) => p.id === guestId).editedByHostAt);

  await submit(guest, publicId, [{ itemId: item.Salmon, quantity: 3 }], { roundId });
  mine = (await guest.get(`/api/outings/${publicId}/my-order`)).data;
  assert.equal(mine.order.editedByHostAt, null);
  assert.equal(mine.order.revision, 3);
});

test('the host editing their own order through the host endpoint is not flagged', async () => {
  const { host, publicId, item, roundId } = await setup();
  const hostId = (await sheet(host, publicId)).data.meId;
  const put = await host.raw('PUT', `/api/outings/${publicId}/host/participants/${hostId}/order`, {
    json: { roundId, items: [{ itemId: item.Tuna, quantity: 1 }] },
  });
  assert.equal(put.status, 200);
  assert.equal(put.data.order.editedByHostAt, null);
});

test('host order changes follow the same rules as a guest’s own', async () => {
  const { host, publicId, roomCode, item, roundId } = await setup();
  const guest = await join(roomCode, 'Guest');
  const guestId = (await sheet(host, publicId)).data.people.find((p) => p.displayName === 'Guest').id;
  const put = (pid, items) =>
    host.raw('PUT', `/api/outings/${publicId}/host/participants/${pid}/order`, { json: { roundId, items } });

  assert.equal((await put(guestId, [{ itemId: item.Salmon, quantity: 100 }])).status, 400);

  // Sold out: can't be added.
  await host.raw('PATCH', `/api/outings/${publicId}/host/menu/items/${item.Spider}`, { json: { isAvailable: false } });
  assert.equal((await put(guestId, [{ itemId: item.Spider, quantity: 1 }])).status, 409);

  // Another outing's item and another outing's person are refused.
  const other = await setup();
  assert.equal((await put(guestId, [{ itemId: other.item.Salmon, quantity: 1 }])).status, 400);
  const otherHostId = (await sheet(other.host, other.publicId)).data.meId;
  assert.equal((await put(otherHostId, [{ itemId: item.Salmon, quantity: 1 }])).status, 404);
  assert.equal((await put('abc', [])).status, 404);
  assert.equal((await host.get(`/api/outings/${publicId}/host/participants/999999/order`)).status, 404);
  void guest;
});

test('guests get 403 on every new host endpoint', async () => {
  const { host, publicId, roomCode, roundId } = await setup();
  const guest = await join(roomCode, 'Guest');
  const hostId = (await sheet(host, publicId)).data.meId;
  const base = `/api/outings/${publicId}/host/participants`;
  assert.equal((await guest.post(base, { displayName: 'Sneaky' })).status, 403);
  assert.equal((await guest.get(`${base}/${hostId}/order`)).status, 403);
  assert.equal((await guest.raw('PUT', `${base}/${hostId}/order`, { json: { roundId, items: [] } })).status, 403);
  assert.equal((await phone().post(base, { displayName: 'Stranger' })).status, 401);
});
