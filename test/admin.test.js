// Admin page (tunnel on/off) and the Share screen's public + home links.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';
import { makeClient } from './helpers/client.js';
import { createFakeTunnel, createTunnelControl } from '../src/tunnel.js';

const HOME = 'https://groupsoosh.home.example';
const PUBLIC = 'https://fake-tunnel-name.trycloudflare.com';

async function withServer(opts, fn) {
  const srv = await startTestServer(opts);
  try {
    await fn(srv, () => makeClient(srv.baseUrl));
  } finally {
    await srv.close();
  }
}

async function createOuting(client) {
  const res = await client.post('/api/outings', { name: 'Dinner', restaurantName: 'Place', hostName: 'Host' });
  assert.equal(res.status, 201);
  return res.data;
}

// --- Admin access -------------------------------------------------------------

test('admin is a plain 404 unless the direct peer is listed in ADMIN_PEERS', async () => {
  await withServer({}, async (srv, phone) => {
    assert.equal((await phone().get('/admin')).status, 404);
    assert.equal((await phone().get('/api/admin/tunnel')).status, 404);
    assert.equal((await phone().post('/api/admin/tunnel', { action: 'stop' })).status, 404);
    assert.deepEqual(srv.tunnel.calls, []);
  });
});

test('a forged X-Forwarded-For cannot reach admin', async () => {
  await withServer({ env: { ADMIN_PEERS: '192.168.38.199', TRUST_PROXY: 'loopback' } }, async (srv, phone) => {
    const headers = { 'x-forwarded-for': '192.168.38.199' };
    assert.equal((await phone().get('/admin', { headers })).status, 404);
    assert.equal((await phone().post('/api/admin/tunnel', { action: 'stop' }, { headers })).status, 404);
    assert.deepEqual(srv.tunnel.calls, []);
  });
});

test('from an allowed peer: status, then stop, start and restart the tunnel', async () => {
  const tunnel = createFakeTunnel({ url: PUBLIC, active: true });
  await withServer({ env: { ADMIN_PEERS: '127.0.0.1', HOME_URL: HOME }, tunnel }, async (srv, phone) => {
    const admin = phone();
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);

    assert.deepEqual((await admin.get('/api/admin/tunnel')).data, {
      state: 'active',
      publicUrl: PUBLIC,
      homeUrl: HOME,
      baseUrl: null,
    });

    assert.equal((await admin.post('/api/admin/tunnel', { action: 'stop' })).status, 202);
    assert.deepEqual(
      (await admin.get('/api/admin/tunnel')).data,
      { state: 'inactive', publicUrl: null, homeUrl: HOME, baseUrl: null },
    );
    assert.equal((await admin.post('/api/admin/tunnel', { action: 'start' })).status, 202);
    assert.equal((await admin.post('/api/admin/tunnel', { action: 'restart' })).status, 202);
    assert.deepEqual(tunnel.calls, ['stop', 'start', 'restart']);
  });
});

test('admin rejects unknown actions and non-JSON posts', async () => {
  await withServer({ env: { ADMIN_PEERS: '127.0.0.1' } }, async (srv, phone) => {
    const bad = await phone().post('/api/admin/tunnel', { action: 'rm -rf' });
    assert.equal(bad.status, 400);
    const form = await phone().raw('POST', '/api/admin/tunnel', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    assert.equal(form.status, 415);
    assert.deepEqual(srv.tunnel.calls, []);
  });
});

test('a refused systemctl call comes back as a 502 with its message', async () => {
  const tunnel = {
    status: async () => ({ state: 'active', publicUrl: PUBLIC }),
    control: async () => {
      throw new Error('Access denied');
    },
  };
  await withServer({ env: { ADMIN_PEERS: '127.0.0.1' }, tunnel }, async (srv, phone) => {
    const res = await phone().post('/api/admin/tunnel', { action: 'stop' });
    assert.equal(res.status, 502);
    assert.match(res.data.message, /Access denied/);
  });
});

// --- Share: both links ------------------------------------------------------------

test('share lists the public tunnel link first, then the home link, with a QR for each', async () => {
  const tunnel = createFakeTunnel({ url: PUBLIC, active: true });
  await withServer({ env: { HOME_URL: HOME }, tunnel }, async (srv, phone) => {
    const host = phone();
    const { publicId, roomCode, hostUrl } = await createOuting(host);
    const token = new URL(hostUrl).pathname.slice(3);

    const share = (await host.get(`/api/outings/${publicId}/host/share`)).data;
    assert.deepEqual(share.links, [
      { kind: 'public', inviteUrl: `${PUBLIC}/j/${roomCode}`, hostUrl: `${PUBLIC}/h/${token}` },
      { kind: 'home', inviteUrl: `${HOME}/j/${roomCode}`, hostUrl: `${HOME}/h/${token}` },
    ]);
    assert.equal(share.tunnel.state, 'active');

    for (const kind of ['public', 'home']) {
      const qr = await host.get(`/api/outings/${publicId}/host/qr.svg?for=${kind}`);
      assert.equal(qr.status, 200, kind);
      assert.match(qr.data, /^<svg/);
    }
    assert.equal((await host.get(`/api/outings/${publicId}/host/qr.svg?for=nope`)).status, 404);
  });
});

test('with the tunnel off, share offers only the home link and says the tunnel is off', async () => {
  const tunnel = createFakeTunnel({ url: PUBLIC, active: false });
  await withServer({ env: { HOME_URL: HOME }, tunnel }, async (srv, phone) => {
    const host = phone();
    const { publicId } = await createOuting(host);
    const share = (await host.get(`/api/outings/${publicId}/host/share`)).data;
    assert.deepEqual(share.links.map((l) => l.kind), ['home']);
    assert.equal(share.tunnel.state, 'inactive');
    assert.equal((await host.get(`/api/outings/${publicId}/host/qr.svg?for=public`)).status, 404);
  });
});

// --- Tunnel control (systemctl and cloudflared metrics, faked) ---------------------

function fakeExec(responses) {
  const calls = [];
  const exec = async (file, args) => {
    calls.push([file, ...args]);
    return responses[args[0] === 'is-active' ? 'is-active' : args[1]] ?? { code: 0, stdout: '', stderr: '' };
  };
  return { exec, calls };
}
const jsonResponse = (body) => async () => new Response(JSON.stringify(body), { status: 200 });

test('tunnel status reads systemctl and the cloudflared quicktunnel endpoint', async () => {
  const { exec, calls } = fakeExec({ 'is-active': { code: 0, stdout: 'active\n', stderr: '' } });
  const t = createTunnelControl({
    unit: 'cloudflared-quick.service',
    metricsUrl: 'http://127.0.0.1:20241',
    exec,
    fetchImpl: jsonResponse({ hostname: 'bear-rocket-latex-corners.trycloudflare.com' }),
  });
  assert.deepEqual(await t.status(), {
    state: 'active',
    publicUrl: 'https://bear-rocket-latex-corners.trycloudflare.com',
  });
  assert.deepEqual(calls, [['systemctl', 'is-active', 'cloudflared-quick.service']]);
});

test('tunnel status ignores a hostname that is not a trycloudflare address', async () => {
  const { exec } = fakeExec({ 'is-active': { code: 0, stdout: 'active\n', stderr: '' } });
  const t = createTunnelControl({
    unit: 'u',
    metricsUrl: 'http://127.0.0.1:20241',
    exec,
    fetchImpl: jsonResponse({ hostname: 'evil.example.com' }),
  });
  assert.equal((await t.status()).publicUrl, null);
});

test('an inactive tunnel has no public address', async () => {
  const { exec } = fakeExec({ 'is-active': { code: 3, stdout: 'inactive\n', stderr: '' } });
  let fetched = false;
  const t = createTunnelControl({
    unit: 'u',
    metricsUrl: 'http://127.0.0.1:20241',
    exec,
    fetchImpl: async () => {
      fetched = true;
      return new Response('{}');
    },
  });
  assert.deepEqual(await t.status(), { state: 'inactive', publicUrl: null });
  assert.equal(fetched, false);
});

test('tunnel control calls systemctl without prompting and reports refusals', async () => {
  const { exec, calls } = fakeExec({
    stop: { code: 1, stdout: '', stderr: 'Failed to stop u: Access denied\n' },
  });
  const t = createTunnelControl({ unit: 'cloudflared-quick.service', metricsUrl: 'http://127.0.0.1:1', exec });
  await t.control('restart');
  assert.deepEqual(calls.at(-1), ['systemctl', '--no-ask-password', 'restart', 'cloudflared-quick.service']);
  await assert.rejects(t.control('stop'), /Access denied/);
  await assert.rejects(t.control('enable'), /Unknown tunnel action/);
});
