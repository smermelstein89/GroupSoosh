// M6: lock, unlock and rounds. The first two tests are the milestone's
// "done when" checks (one printed page is checked in the browser).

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

async function setup() {
  const host = phone();
  const created = await host.post('/api/outings', {
    name: 'Dinner',
    restaurantName: `Round Test ${++n}`,
    hostName: 'Host',
    menuText: 'Sashimi:\nSalmon | 1 piece\nTuna | 1 piece',
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { publicId, roomCode } = created.data;
  const url = `/api/outings/${publicId}`;
  const guest = phone();
  assert.equal((await guest.post(`/api/join/${roomCode}`, { displayName: 'Guest' })).status, 201);
  const menu = (await host.get(`${url}/menu`)).data;
  const item = Object.fromEntries(menu.categories.flatMap((c) => c.items).map((i) => [i.name, i.id]));
  const round1 = (await guest.get(`${url}/my-order`)).data.round;
  const change = (action, roundId, client = host) => client.post(`${url}/host/round/${action}`, { roundId });
  const order = (client, name, quantity, roundId) =>
    client.raw('PUT', `${url}/my-order`, { json: { roundId, items: name ? [{ itemId: item[name], quantity }] : [] } });
  const mine = async (client) => (await client.get(`${url}/my-order`)).data;
  const sheet = async (query = '') => (await host.get(`${url}/sheet${query}`)).data;
  return { host, guest, url, roomCode, item, round1, change, order, mine, sheet };
}

test('done when: a submit after lock returns 409, and the submitted order stands', async () => {
  const { host, guest, url, item, round1, change, order, mine } = await setup();
  assert.equal((await order(guest, 'Salmon', 2, round1.id)).status, 200);

  const locked = await change('lock', round1.id);
  assert.equal(locked.status, 200, JSON.stringify(locked.data));
  assert.equal(locked.data.round.status, 'locked');
  assert.match(locked.data.round.lockedAt, /^\d{4}-/);

  for (const roundId of [round1.id, undefined]) {
    const late = await order(guest, 'Tuna', 5, roundId);
    assert.equal(late.status, 409);
    assert.equal(late.data.error, 'round_locked');
  }
  const after = await mine(guest);
  assert.equal(after.round.status, 'locked', 'the phone learns it is locked');
  assert.deepEqual(after.order.items, [{ itemId: item.Salmon, quantity: 2 }]);
  assert.equal(after.order.revision, 1);

  // The lock holds for the host too, on their own order and anyone else's.
  assert.equal((await order(host, 'Tuna', 1, round1.id)).status, 409);
  const guestId = (await guest.get(url)).data.me.participantId;
  const edit = await host.raw('PUT', `${url}/host/participants/${guestId}/order`, { json: { roundId: round1.id, items: [] } });
  assert.equal(edit.status, 409);
});

test('done when: round 2 starts empty, and round 1 keeps its orders', async () => {
  const { guest, item, round1, change, order, mine, sheet } = await setup();
  await order(guest, 'Salmon', 2, round1.id);
  await change('lock', round1.id);
  const next = await change('next', round1.id);
  assert.equal(next.status, 200, JSON.stringify(next.data));
  const round2 = next.data.round;
  assert.deepEqual([round2.number, round2.status, round2.lockedAt], [2, 'open', null]);

  const fresh = await mine(guest);
  assert.equal(fresh.round.id, round2.id);
  assert.equal(fresh.order, null);
  assert.equal(fresh.earlier.length, 1);
  assert.equal(fresh.earlier[0].round, 1);
  assert.deepEqual(fresh.earlier[0].order.items, [{ itemId: item.Salmon, quantity: 2 }]);

  const empty = await sheet();
  assert.equal(empty.round.number, 2);
  assert.equal(empty.summary.quantity, 0);
  assert.ok(empty.people.every((p) => p.status === 'joined'));

  // A phone still holding its round 1 draft can't submit it into round 2.
  const stale = await order(guest, 'Salmon', 9, round1.id);
  assert.equal(stale.status, 409);
  assert.equal(stale.data.error, 'round_changed');

  assert.equal((await order(guest, 'Tuna', 4, round2.id)).status, 200);
  const one = await sheet('?round=1');
  assert.equal(one.round.number, 1);
  assert.equal(one.currentRound.number, 2);
  assert.equal(one.items.find((i) => i.name === 'Salmon').total, 2);
  assert.equal(one.items.find((i) => i.name === 'Tuna').total, 0);
  const two = await sheet();
  assert.equal(two.items.find((i) => i.name === 'Tuna').total, 4);
  assert.equal(two.items.find((i) => i.name === 'Salmon').total, 0);
  assert.deepEqual(two.rounds.map((r) => [r.number, r.status, r.quantity]), [[1, 'locked', 2], [2, 'open', 4]]);
});

test('unlock reopens the round with every order as it was', async () => {
  const { guest, round1, change, order, mine } = await setup();
  await order(guest, 'Salmon', 2, round1.id);
  await change('lock', round1.id);
  const open = await change('unlock', round1.id);
  assert.deepEqual([open.data.round.id, open.data.round.status, open.data.round.lockedAt], [round1.id, 'open', null]);
  assert.equal((await mine(guest)).order.items[0].quantity, 2);
  assert.equal((await order(guest, 'Salmon', 3, round1.id)).status, 200);
});

test('late arrivals can join a locked round, then order once the next one starts', async () => {
  const { roomCode, round1, change, order, mine } = await setup();
  await change('lock', round1.id);
  const late = phone();
  assert.equal((await late.post(`/api/join/${roomCode}`, { displayName: 'Late' })).status, 201);
  assert.equal((await mine(late)).round.status, 'locked');
  assert.equal((await order(late, 'Salmon', 1, round1.id)).status, 409);
  const round2 = (await change('next', round1.id)).data.round;
  assert.equal((await order(late, 'Salmon', 1, round2.id)).status, 200);
});

test('a stale tab or a double tap changes nothing', async () => {
  const { round1, change, sheet } = await setup();
  const early = await change('next', round1.id);
  assert.equal(early.status, 409);
  assert.equal(early.data.error, 'round_open');

  const v0 = (await sheet()).version;
  const first = await change('lock', round1.id);
  const again = await change('lock', round1.id);
  assert.equal(again.status, 200);
  assert.equal(again.data.round.lockedAt, first.data.round.lockedAt);
  assert.equal((await sheet()).version, v0 + 1, 'phones poll on version: one change, one bump');

  await change('next', round1.id);
  for (const action of ['lock', 'unlock', 'next']) {
    const res = await change(action, round1.id);
    assert.equal(res.status, 409, action);
    assert.equal(res.data.error, 'round_changed');
  }
  assert.deepEqual((await sheet()).rounds.map((r) => r.status), ['locked', 'open']);
  for (const bad of [undefined, 'x', -1, 1.5]) assert.equal((await change('lock', bad)).status, 400);
});

test('only this outing’s host can lock, unlock or start a round', async () => {
  const { host, guest, url, round1, change, sheet } = await setup();
  const other = await setup();
  for (const action of ['lock', 'unlock', 'next']) {
    assert.equal((await change(action, round1.id, guest)).status, 403);
    assert.equal((await change(action, round1.id, phone())).status, 401);
    assert.equal((await change(action, round1.id, other.host)).status, 401);
    // The host of one outing can't reach another outing's round by its id.
    assert.equal((await host.post(`${url}/host/round/${action}`, { roundId: other.round1.id })).status, 409);
  }
  assert.equal((await sheet()).round.status, 'open');
  assert.equal((await other.sheet()).round.status, 'open');
});

test('the sheet refuses rounds that don’t exist', async () => {
  const { host, url } = await setup();
  assert.equal((await host.get(`${url}/sheet?round=2`)).status, 404);
  for (const bad of ['0', 'x', '1.5', '-1']) assert.equal((await host.get(`${url}/sheet?round=${bad}`)).status, 400, bad);
});
