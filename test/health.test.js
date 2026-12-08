import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/server.js';

let srv;
before(async () => {
  srv = await startTestServer();
});
after(async () => {
  await srv.close();
});

test('GET /health reports ok and the schema version', async () => {
  const res = await fetch(`${srv.baseUrl}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, schemaVersion: 2 });
});

test('home page is served', async () => {
  const res = await fetch(`${srv.baseUrl}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /GroupSoosh/);
});

test('unknown /api path returns a JSON 404', async () => {
  const res = await fetch(`${srv.baseUrl}/api/nope`);
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'not_found' });
});

test('malformed JSON body returns 400, not 500', async () => {
  const res = await fetch(`${srv.baseUrl}/api/anything`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json',
  });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'invalid_json' });
});

test('server does not advertise Express', async () => {
  const res = await fetch(`${srv.baseUrl}/health`);
  assert.equal(res.headers.get('x-powered-by'), null);
});
