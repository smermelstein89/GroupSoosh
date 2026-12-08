import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { createFakeTunnel } from '../../src/tunnel.js';
import { makeDb } from './db.js';

/**
 * Starts the app on a random free port with an in-memory database and a fake
 * tunnel (no systemctl, no cloudflared). `env` adds config variables; `tunnel`
 * replaces the fake.
 */
export async function startTestServer({ env = {}, tunnel = createFakeTunnel({ active: false }) } = {}) {
  const db = makeDb();
  // Tests create many outings from one IP: open creation and no rate limits,
  // unless a test turns them back on.
  const config = loadConfig({ NODE_ENV: 'test', OPEN_CREATE: 'true', RATE_LIMITS: 'off', ...env });
  const app = createApp({ db, config, tunnel });

  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });

  const { port } = server.address();
  return {
    db,
    tunnel,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          db.close();
          resolve();
        });
      }),
  };
}
