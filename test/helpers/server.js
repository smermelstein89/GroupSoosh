import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { makeDb } from './db.js';

/** Starts the app on a random free port with an in-memory database. */
export async function startTestServer() {
  const db = makeDb();
  const config = loadConfig({ NODE_ENV: 'test' });
  const app = createApp({ db, config });

  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });

  const { port } = server.address();
  return {
    db,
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
