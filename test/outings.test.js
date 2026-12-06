// M2: outings and joining. The first three tests are the milestone's "done when" checks.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestServer } from './helpers/server.js';
import { makeClient, pathOf } from './helpers/client.js';
import { ROOM_CODE_ALPHABET } from '../src/tokens.js';

let srv;
before(async () => {
  srv = await startTestServer();
});
after(async () => {
  await srv.close();
});

const phone = () => makeClient(srv.baseUrl);

async function createOuting(host = phone(), overrides = {}) {
  const res = await host.post('/api/outings', {
    name: 'Friday sushi',
    restaurantName: 'Sushi Place',
    hostName: 'Scott',
    ...overrides,
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return { host, ...res.data };
}

async function join(client, roomCode, displayName) {
  return client.post(`/api/join/${roomCode}`, { displayName });
}

// --- Done-when checks -------------------------------------------------------

test('done when: two phones join one outing and the host sees both', async () => {
  const { host, publicId, roomCode } = await createOuting();
  const a = phone();
  const b = phone();

  assert.equal((await join(a, roomCode, 'Alex')).status, 201);
  assert.equal((await join(b, roomCode, 'Bea')).status, 201);

  assert.equal((await a.get(`/api/outings/${publicId}`)).data.me.displayName, 'Alex');
  assert.equal((await b.get(`/api/outings/${publicId}`)).data.me.displayName, 'Bea');

  const dash = await host.get(`/api/outings/${publicId}/host`);
  assert.equal(dash.status, 200);
  assert.deepEqual(
    dash.data.participants.map((p) => [p.displayName, p.isHost]),
    [
      ['Scott', true],
      ['Alex', false],
      ['Bea', false],
    ],
  );
});

test('done when: a participant cookie gets 403 on every host endpoint', async () => {
  const { host, publicId, roomCode } = await createOuting();
  const guest = phone();
  await join(guest, roomCode, 'Alex');
  const someoneId = (await host.get(`/api/outings/${publicId}/host`)).data.participants[1].id;

  const hostEndpoints = [
    ['GET', `/api/outings/${publicId}/host`],
    ['GET', `/api/outings/${publicId}/host/share`],
    ['GET', `/api/outings/${publicId}/host/qr.svg`],
    ['POST', `/api/outings/${publicId}/host/participants/${someoneId}/rejoin-link`],
  ];
  for (const [method, path] of hostEndpoints) {
    const asGuest = await guest.raw(method, path, { json: method === 'POST' ? {} : undefined });
    assert.equal(asGuest.status, 403, `${method} ${path} as participant`);
    const asNobody = await phone().raw(method, path, { json: method === 'POST' ? {} : undefined });
    assert.equal(asNobody.status, 401, `${method} ${path} with no cookie`);
    const asHost = await host.raw(method, path, { json: method === 'POST' ? {} : undefined });
    assert.equal(asHost.status, 200, `${method} ${path} as host`);
  }
});

test('done when: a rejoin link restores the identity on a third browser', async () => {
  const { publicId, roomCode } = await createOuting();
  const first = phone();
  await join(first, roomCode, 'Alex');
  const { rejoinUrl } = (await first.get(`/api/outings/${publicId}`)).data.me;
  assert.match(pathOf(rejoinUrl), /^\/r\/[A-Za-z0-9_-]{43}$/);

  const third = phone();
  assert.equal((await third.get(`/api/outings/${publicId}`)).status, 401);
  const redirect = await third.get(pathOf(rejoinUrl));
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), `/o/${publicId}`);

  const me = (await third.get(`/api/outings/${publicId}`)).data.me;
  assert.equal(me.displayName, 'Alex');
  assert.equal(me.isHost, false);
});

// --- Creating ---------------------------------------------------------------

test('create sets secure-style identity cookies and returns a host link', async () => {
  const host = phone();
  const res = await host.post('/api/outings', { name: 'Lunch', restaurantName: 'Noodle Bar', hostName: 'Sam' });
  assert.equal(res.status, 201);
  assert.match(res.data.roomCode, new RegExp(`^[${ROOM_CODE_ALPHABET}]{6}$`));
  assert.match(res.data.publicId, /^[A-Za-z0-9_-]{16}$/);
  assert.match(pathOf(res.data.hostUrl), /^\/h\/[A-Za-z0-9_-]{43}$/);

  const cookies = res.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  for (const c of cookies) {
    assert.match(c, /HttpOnly/i);
    assert.match(c, /SameSite=Lax/i);
    assert.match(c, /Path=\//);
  }
  assert.ok(cookies.some((c) => c.startsWith(`gs_h_${res.data.publicId}=`)));
  assert.ok(cookies.some((c) => c.startsWith(`gs_p_${res.data.publicId}=`)));

  const me = (await host.get(`/api/outings/${res.data.publicId}`)).data.me;
  assert.deepEqual([me.displayName, me.isHost], ['Sam', true]);
});

test('Secure is set on cookies when the config asks for it', async () => {
  const { createApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const { makeDb } = await import('./helpers/db.js');
  const db = makeDb();
  const app = createApp({ db, config: loadConfig({ NODE_ENV: 'production' }) });
  const server = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  try {
    const res = await makeClient(`http://127.0.0.1:${server.address().port}`).post('/api/outings', {
      name: 'x',
      restaurantName: 'y',
      hostName: 'z',
    });
    for (const c of res.headers.getSetCookie()) assert.match(c, /;\s*Secure/i);
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
});

test('creating an outing makes round 1, the host participant, and stores only token hashes', async () => {
  const { host, publicId, hostUrl } = await createOuting();
  const outing = srv.db.prepare('SELECT * FROM outings WHERE public_id = ?').get(publicId);
  const hostToken = pathOf(hostUrl).slice(3);

  assert.notEqual(outing.host_token_hash, hostToken);
  assert.equal(outing.host_token_hash, crypto.createHash('sha256').update(hostToken).digest('hex'));
  const participantToken = host.jar.get(`gs_p_${publicId}`);
  const row = srv.db.prepare('SELECT * FROM participants WHERE outing_id = ?').get(outing.id);
  assert.equal(row.token_hash, crypto.createHash('sha256').update(participantToken).digest('hex'));
  assert.equal(row.is_host, 1);

  const rounds = srv.db.prepare('SELECT number, status FROM rounds WHERE outing_id = ?').all(outing.id);
  assert.deepEqual(rounds, [{ number: 1, status: 'open' }]);
});

test('saved restaurants are reused by id and by name', async () => {
  await createOuting(phone(), { restaurantName: 'Reuse Me' });
  await createOuting(phone(), { restaurantName: '  reuse   me ' });
  const list = (await phone().get('/api/restaurants')).data.restaurants;
  const matches = list.filter((r) => r.name.toLowerCase() === 'reuse me');
  assert.equal(matches.length, 1);

  const byId = await createOuting(phone(), { restaurantName: undefined, restaurantId: matches[0].id });
  assert.equal(byId.restaurantName, 'Reuse Me');

  const missing = await phone().post('/api/outings', { name: 'x', restaurantId: 999999, hostName: 'y' });
  assert.equal(missing.status, 400);
  assert.equal(missing.data.field, 'restaurantId');
});

test('create rejects bad input with a 400 naming the field', async () => {
  const cases = [
    [{ name: '', restaurantName: 'R', hostName: 'H' }, 'name'],
    [{ name: 'x'.repeat(101), restaurantName: 'R', hostName: 'H' }, 'name'],
    [{ name: 'N', restaurantName: '   ', hostName: 'H' }, 'restaurantName'],
    [{ name: 'N', restaurantName: 'R', hostName: 'x'.repeat(31) }, 'displayName'],
    [{ name: 'N', restaurantName: 'R', hostName: 'line\nbreak' }, 'displayName'],
    [{ name: 'N', restaurantName: 'R', hostName: 42 }, 'displayName'],
    [{ name: 'N', restaurantId: 'abc', hostName: 'H' }, 'restaurantId'],
  ];
  for (const [body, field] of cases) {
    const res = await phone().post('/api/outings', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.data.field, field, JSON.stringify(body));
    assert.ok(res.data.message);
  }
});

test('API writes must be JSON (blocks cross-site form posts)', async () => {
  const res = await phone().raw('POST', '/api/outings', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(res.status, 415);
  assert.equal(res.data.error, 'json_only');
});

// --- Joining ----------------------------------------------------------------

test('join page info works with lowercase codes and spaces; unknown codes are 404', async () => {
  const { roomCode, publicId } = await createOuting();
  const messy = `${roomCode.slice(0, 3).toLowerCase()} ${roomCode.slice(3)}`;
  const info = await phone().get(`/api/join/${encodeURIComponent(messy)}`);
  assert.equal(info.status, 200);
  assert.deepEqual(info.data.outing, { publicId, name: 'Friday sushi', restaurantName: 'Sushi Place' });
  assert.equal(info.data.alreadyJoined, false);

  assert.equal((await phone().get('/api/join/ZZZZZZ')).status, 404);
  assert.equal((await phone().get('/api/join/00OO11')).status, 404); // not valid code characters
});

test('a duplicate name (ignoring case) is refused with the rejoin hint', async () => {
  const { roomCode } = await createOuting();
  await join(phone(), roomCode, 'Alex');
  const dup = await join(phone(), roomCode, '  alex ');
  assert.equal(dup.status, 409);
  assert.equal(dup.data.error, 'name_taken');
  assert.match(dup.data.message, /rejoin link/);
  // The host's name counts too.
  assert.equal((await join(phone(), roomCode, 'SCOTT')).status, 409);
});

test('the same phone joining again keeps its identity instead of adding a person', async () => {
  const { host, publicId, roomCode } = await createOuting();
  const a = phone();
  await join(a, roomCode, 'Alex');
  assert.equal((await a.get(`/api/join/${roomCode}`)).data.alreadyJoined, true);
  const again = await join(a, roomCode, 'Someone Else');
  assert.equal(again.status, 200);
  assert.equal(again.data.displayName, 'Alex');
  assert.equal((await host.get(`/api/outings/${publicId}/host`)).data.participants.length, 2);
});

test('a finished outing cannot be joined', async () => {
  const { publicId, roomCode } = await createOuting();
  srv.db
    .prepare(
      "UPDATE outings SET status = 'complete', completed_at = '2026-12-06T00:00:00.000Z' WHERE public_id = ?",
    )
    .run(publicId);
  assert.equal((await join(phone(), roomCode, 'Late')).status, 404);
});

test('joining bumps the outing version (for M5 polling)', async () => {
  const { host, publicId, roomCode } = await createOuting();
  const v1 = (await host.get(`/api/outings/${publicId}`)).data.outing.version;
  await join(phone(), roomCode, 'Alex');
  const v2 = (await host.get(`/api/outings/${publicId}`)).data.outing.version;
  assert.equal(v2, v1 + 1);
});

// --- Identity boundaries ----------------------------------------------------

test("one outing's cookies give no access to another outing", async () => {
  const one = await createOuting();
  const two = await createOuting();
  const guest = phone();
  await join(guest, one.roomCode, 'Alex');

  assert.equal((await guest.get(`/api/outings/${two.publicId}`)).status, 401);
  assert.equal((await one.host.get(`/api/outings/${two.publicId}/host`)).status, 401);

  // Even a cookie copied under the other outing's name is rejected.
  const stolen = phone();
  stolen.jar.set(`gs_h_${two.publicId}`, one.host.jar.get(`gs_h_${one.publicId}`));
  stolen.jar.set(`gs_p_${two.publicId}`, guest.jar.get(`gs_p_${one.publicId}`));
  assert.equal((await stolen.get(`/api/outings/${two.publicId}`)).status, 401);
});

test('unknown or malformed outing ids are 404', async () => {
  assert.equal((await phone().get('/api/outings/AAAAAAAAAAAAAAAA')).status, 404);
  assert.equal((await phone().get('/api/outings/not-an-id')).status, 404);
});

test('the host link restores the host on a new phone', async () => {
  const { publicId, hostUrl } = await createOuting();
  const newPhone = phone();
  const res = await newPhone.get(pathOf(hostUrl));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `/o/${publicId}/host`);
  assert.equal((await newPhone.get(`/api/outings/${publicId}/host`)).status, 200);
  const me = (await newPhone.get(`/api/outings/${publicId}`)).data.me;
  assert.deepEqual([me.displayName, me.isHost], ['Scott', true]);
});

test('bad host and rejoin links are 404, not a crash', async () => {
  const fake = 'A'.repeat(43);
  for (const path of [`/h/${fake}`, `/r/${fake}`, '/h/short', '/r/short']) {
    const res = await phone().get(path);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get('set-cookie'), null, path);
  }
});

test('the host can issue a new rejoin link; the old one stops working', async () => {
  const { host, publicId, roomCode } = await createOuting();
  const a = phone();
  await join(a, roomCode, 'Alex');
  const oldUrl = (await a.get(`/api/outings/${publicId}`)).data.me.rejoinUrl;
  const alex = (await host.get(`/api/outings/${publicId}/host`)).data.participants.find(
    (p) => p.displayName === 'Alex',
  );

  const res = await host.post(`/api/outings/${publicId}/host/participants/${alex.id}/rejoin-link`, {});
  assert.equal(res.status, 200);
  assert.equal(res.data.displayName, 'Alex');

  assert.equal((await phone().get(pathOf(oldUrl))).status, 404);
  assert.equal((await a.get(`/api/outings/${publicId}`)).status, 401);
  const newPhone = phone();
  assert.equal((await newPhone.get(pathOf(res.data.rejoinUrl))).status, 302);
  assert.equal((await newPhone.get(`/api/outings/${publicId}`)).data.me.displayName, 'Alex');
});

test('a new rejoin link is refused for the host and for people in other outings', async () => {
  const { host, publicId } = await createOuting();
  const other = await createOuting();
  const otherGuest = phone();
  await join(otherGuest, other.roomCode, 'Alex');
  const [hostRow] = (await host.get(`/api/outings/${publicId}/host`)).data.participants;
  const [, otherRow] = (await other.host.get(`/api/outings/${other.publicId}/host`)).data.participants;

  const base = `/api/outings/${publicId}/host/participants`;
  assert.equal((await host.post(`${base}/${hostRow.id}/rejoin-link`, {})).status, 400);
  assert.equal((await host.post(`${base}/${otherRow.id}/rejoin-link`, {})).status, 404);
  assert.equal((await host.post(`${base}/abc/rejoin-link`, {})).status, 404);
});

// --- Share ------------------------------------------------------------------

test('with no tunnel and no home address, share falls back to the address in use', async () => {
  const { host, publicId, roomCode, hostUrl } = await createOuting();
  const share = await host.get(`/api/outings/${publicId}/host/share`);
  assert.equal(share.data.roomCode, roomCode);
  assert.deepEqual(share.data.links, [
    { kind: 'current', inviteUrl: `${srv.baseUrl}/j/${roomCode}`, hostUrl },
  ]);

  const qr = await host.get(`/api/outings/${publicId}/host/qr.svg`);
  assert.match(qr.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(qr.data, /^<svg/);
});

// --- Pages ------------------------------------------------------------------

test('every M2 screen is served as HTML', async () => {
  for (const path of ['/', '/new', '/j/K7HQ2M', '/o/AAAAAAAAAAAAAAAA', '/o/AAAAAAAAAAAAAAAA/mine',
    '/o/AAAAAAAAAAAAAAAA/host', '/o/AAAAAAAAAAAAAAAA/host/share']) {
    const res = await phone().get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), /text\/html/, path);
  }
});
