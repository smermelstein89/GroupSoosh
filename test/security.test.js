// Host passcode (who may create outings) and rate limits.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';
import { makeClient } from './helpers/client.js';
import { createHostAccess } from '../src/services/host-access.js';
import { clientIp } from '../src/rate-limit.js';

const PUBLIC = { OPEN_CREATE: 'false' }; // like the public tunnel: no home-network peer
const outingBody = (n = 1) => ({ name: 'Dinner', restaurantName: `Place ${n}`, hostName: 'Host' });

async function withServer(env, fn) {
  const srv = await startTestServer({ env });
  try {
    await fn(srv, () => makeClient(srv.baseUrl));
  } finally {
    await srv.close();
  }
}

// --- Host passcode ---------------------------------------------------------------

test('with no passcode set, nobody on the public address can create outings or list restaurants', async () => {
  await withServer(PUBLIC, async (srv, phone) => {
    const c = phone();
    assert.deepEqual((await c.get('/api/create-access')).data, { allowed: false, passcodeSet: false });
    const res = await c.post('/api/outings', outingBody());
    assert.equal(res.status, 403);
    assert.match(res.data.message, /Admin page/);
    assert.equal((await c.get('/api/restaurants')).status, 403);
    assert.equal((await c.post('/api/create-access', { passcode: 'anything' })).status, 403);
    assert.equal(srv.db.prepare('SELECT count(*) AS n FROM outings').get().n, 0);
  });
});

test('the right passcode lets that phone create outings; the phone is remembered; others are not', async () => {
  await withServer(PUBLIC, async (srv, phone) => {
    createHostAccess(srv.db).setPasscode('sushi-night');
    const host = phone();
    assert.deepEqual((await host.get('/api/create-access')).data, { allowed: false, passcodeSet: true });

    const wrong = await host.post('/api/create-access', { passcode: 'sushi-day' });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.data.field, 'hostPasscode');

    const right = await host.post('/api/create-access', { passcode: 'sushi-night' });
    assert.equal(right.status, 200);
    assert.ok(host.jar.has('gs_creator'));
    assert.equal(/HttpOnly/.test(right.headers.get('set-cookie')), true);

    assert.equal((await host.get('/api/restaurants')).status, 200);
    assert.equal((await host.post('/api/outings', outingBody())).status, 201);
    assert.equal((await host.post('/api/outings', outingBody(2))).status, 201, 'remembered');

    const stranger = phone();
    assert.equal((await stranger.post('/api/outings', outingBody(3))).status, 403);
    // A made-up creator cookie doesn't work either.
    stranger.jar.set('gs_creator', host.jar.get('gs_creator').replace(/^./, (c) => (c === 'A' ? 'B' : 'A')));
    assert.equal((await stranger.post('/api/outings', outingBody(3))).status, 403);
  });
});

test('changing the passcode signs out every remembered phone', async () => {
  await withServer(PUBLIC, async (srv, phone) => {
    const access = createHostAccess(srv.db);
    access.setPasscode('first-code');
    const host = phone();
    await host.post('/api/create-access', { passcode: 'first-code' });
    assert.equal((await host.post('/api/outings', outingBody())).status, 201);

    access.setPasscode('second-code');
    assert.equal((await host.post('/api/outings', outingBody(2))).status, 403);
    assert.equal((await host.post('/api/create-access', { passcode: 'first-code' })).status, 403);
    assert.equal((await host.post('/api/create-access', { passcode: 'second-code' })).status, 200);
    assert.equal((await host.post('/api/outings', outingBody(2))).status, 201);
  });
});

test('the passcode is stored only as a salted hash', async () => {
  await withServer(PUBLIC, async (srv) => {
    createHostAccess(srv.db).setPasscode('sushi-night');
    const rows = srv.db.prepare('SELECT value FROM settings').all().map((r) => r.value).join(' ');
    assert.ok(!rows.includes('sushi-night'));
    assert.match(rows, /scrypt\$/);
  });
});

test('joining needs no passcode: guests only need the room code', async () => {
  await withServer(PUBLIC, async (srv, phone) => {
    createHostAccess(srv.db).setPasscode('sushi-night');
    const host = phone();
    await host.post('/api/create-access', { passcode: 'sushi-night' });
    const { roomCode } = (await host.post('/api/outings', outingBody())).data;
    assert.equal((await phone().post(`/api/join/${roomCode}`, { displayName: 'Guest' })).status, 201);
  });
});

test('on the home network (through Caddy) creating needs no passcode', async () => {
  await withServer({ ...PUBLIC, ADMIN_PEERS: '127.0.0.1' }, async (srv, phone) => {
    assert.deepEqual((await phone().get('/api/create-access')).data, { allowed: true, passcodeSet: false });
    assert.equal((await phone().post('/api/outings', outingBody())).status, 201);
  });
});

test('admin sets the passcode (6 to 64 characters); it is hidden from everyone else', async () => {
  await withServer({ ...PUBLIC, ADMIN_PEERS: '127.0.0.1' }, async (srv, phone) => {
    const admin = phone();
    assert.deepEqual((await admin.get('/api/admin/host-passcode')).data, { set: false, updatedAt: null });
    assert.equal((await admin.raw('PUT', '/api/admin/host-passcode', { json: { passcode: '12345' } })).status, 400);
    assert.equal((await admin.raw('PUT', '/api/admin/host-passcode', { json: { passcode: 'x'.repeat(65) } })).status, 400);
    const ok = await admin.raw('PUT', '/api/admin/host-passcode', { json: { passcode: 'sushi-night' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.set, true);
    assert.ok(createHostAccess(srv.db).verifyPasscode('sushi-night'));
  });
  await withServer(PUBLIC, async (srv, phone) => {
    assert.equal((await phone().raw('PUT', '/api/admin/host-passcode', { json: { passcode: 'hijacked!' } })).status, 404);
  });
});

// --- Rate limits -------------------------------------------------------------------------

const LIMITED = { RATE_LIMITS: 'on' };
const from = (ip) => ({ headers: { 'cf-connecting-ip': ip } });

test('wrong room codes lock that IP out, even for a right code; other IPs are unaffected', async () => {
  await withServer(LIMITED, async (srv, phone) => {
    const host = phone();
    const { roomCode } = (await host.post('/api/outings', outingBody())).data;
    const guesser = phone();
    for (let i = 0; i < 8; i++) {
      assert.equal((await guesser.get(`/api/join/ZZZZZ${i + 2}`, from('203.0.113.9'))).status, 404);
    }
    const locked = await guesser.get(`/api/join/${roomCode}`, from('203.0.113.9'));
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 60);
    assert.match(locked.data.message, /wrong room codes/);

    const friend = phone();
    assert.equal((await friend.get(`/api/join/${roomCode}`, from('198.51.100.4'))).status, 200);
  });
});

test('wrong passcodes lock out after 5 tries, even with the right one', async () => {
  await withServer({ ...LIMITED, ...PUBLIC }, async (srv, phone) => {
    createHostAccess(srv.db).setPasscode('sushi-night');
    const c = phone();
    for (let i = 0; i < 5; i++) {
      assert.equal((await c.post('/api/create-access', { passcode: `guess-${i}` }, from('203.0.113.7'))).status, 403);
    }
    const res = await c.post('/api/create-access', { passcode: 'sushi-night' }, from('203.0.113.7'));
    assert.equal(res.status, 429);
    assert.equal((await phone().post('/api/create-access', { passcode: 'sushi-night' }, from('198.51.100.1'))).status, 200);
  });
});

test('creating outings is limited to 4 an hour per IP', async () => {
  await withServer(LIMITED, async (srv, phone) => {
    const c = phone();
    for (let i = 0; i < 4; i++) assert.equal((await c.post('/api/outings', outingBody(i), from('203.0.113.5'))).status, 201);
    assert.equal((await c.post('/api/outings', outingBody(9), from('203.0.113.5'))).status, 429);
  });
});

test('submits are limited per person; bad host and rejoin links lock out per IP', async () => {
  await withServer(LIMITED, async (srv, phone) => {
    const host = phone();
    const { publicId } = (await host.post('/api/outings', { ...outingBody(), menuText: 'Miso' }, from('203.0.113.1'))).data;
    let last;
    for (let i = 0; i < 16; i++) last = await host.raw('PUT', `/api/outings/${publicId}/my-order`, { json: { items: [] } });
    assert.equal(last.status, 429);

    const prober = phone();
    const fake = 'A'.repeat(43);
    for (let i = 0; i < 8; i++) assert.equal((await prober.get(`/r/${fake}`, from('203.0.113.66'))).status, 404);
    const blocked = await prober.get(`/h/${fake}`, from('203.0.113.66'));
    assert.equal(blocked.status, 429);
    assert.match(blocked.data, /Too many tries/);
  });
});

test('client IP: CF-Connecting-IP only counts when the request came from the local tunnel', () => {
  const req = (peer, cf, ip) => ({ socket: { remoteAddress: peer }, get: () => cf, ip });
  assert.equal(clientIp(req('127.0.0.1', '203.0.113.9', '127.0.0.1')), '203.0.113.9');
  assert.equal(clientIp(req('::ffff:127.0.0.1', '2001:db8::1', '127.0.0.1')), '2001:db8::1');
  // Through Caddy, a visitor-supplied CF-Connecting-IP is ignored.
  assert.equal(clientIp(req('192.168.38.199', '203.0.113.9', '192.168.8.181')), '192.168.8.181');
  assert.equal(clientIp(req('127.0.0.1', 'not-an-ip', '127.0.0.1')), '127.0.0.1');
});
