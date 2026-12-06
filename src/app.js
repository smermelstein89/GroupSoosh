import express from 'express';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

/**
 * Builds the Express app. Kept separate from server.js so tests can start
 * it on a random port with an in-memory database.
 */
export function createApp({ db, config }) {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(express.json({ limit: '100kb' }));

  // Health check: used by tests now, and by an uptime monitor in M7.
  app.get('/health', (req, res) => {
    try {
      const ok = db.prepare('SELECT 1 AS ok').get().ok === 1;
      const schemaVersion = db.pragma('user_version', { simple: true });
      res.status(ok ? 200 : 503).json({ ok, schemaVersion });
    } catch (err) {
      console.error('Health check failed:', err);
      res.status(503).json({ ok: false });
    }
  });

  // API routes are added here from Milestone 2 on.

  // Any unknown /api path gets a JSON 404, never an HTML page.
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use(
    express.static(PUBLIC_DIR, {
      extensions: ['html'],
      maxAge: config.nodeEnv === 'production' ? '1h' : 0,
    }),
  );

  app.use((req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'too_large' });
    }
    console.error(err);
    res.status(500).json({ error: 'server_error' });
  });

  return app;
}
