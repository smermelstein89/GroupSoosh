import express from 'express';
import { fileURLToPath } from 'node:url';
import { createOutingService } from './services/outings.js';
import { createMenuService } from './services/menus.js';
import { createOrderService } from './services/orders.js';
import { createHostAccess } from './services/host-access.js';
import { createRateLimiter } from './rate-limit.js';
import { outingRoutes, apiErrorHandler } from './routes/outings.js';
import { adminRoutes } from './routes/admin.js';
import { createTunnelControl } from './tunnel.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

// App screens with ids in their path. Each is one static HTML file; its script
// reads the ids from location.pathname and fetches what it needs.
const PAGES = {
  '/new': 'new.html',
  '/j/:roomCode': 'join.html',
  '/o/:publicId': 'order.html',
  '/o/:publicId/mine': 'mine.html',
  '/o/:publicId/table': 'table.html',
  '/o/:publicId/host': 'host.html',
  '/o/:publicId/host/order/:participantId': 'order.html',
  '/o/:publicId/host/print': 'print.html',
  '/o/:publicId/host/share': 'share.html',
  '/o/:publicId/host/menu': 'menu.html',
};

/**
 * Builds the Express app. Kept separate from server.js so tests can start
 * it on a random port with an in-memory database.
 */
export function createApp({ db, config, tunnel }) {
  const app = express();
  const menus = createMenuService(db);
  const outings = createOutingService(db, { menus });
  const orders = createOrderService(db);
  const access = createHostAccess(db);
  const limiter = createRateLimiter({ enabled: config.rateLimits });
  tunnel ??= createTunnelControl({ unit: config.tunnelUnit, metricsUrl: config.tunnelMetricsUrl });
  const routes = outingRoutes({ outings, menus, orders, access, limiter, config, tunnel });

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  // Writes to the API must be JSON. A cross-site HTML form can't send JSON,
  // which (with SameSite=Lax cookies) blocks cross-site request forgery.
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.is('application/json')) return next();
    res.status(415).json({ error: 'json_only', message: 'Send a JSON body.' });
  });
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

  // API responses describe one person's view; never cache them.
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(adminRoutes({ config, tunnel, menus, access }));
  app.use('/api', routes.api);
  app.use(routes.links);

  // Any unknown /api path gets a JSON 404, never an HTML page.
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  for (const [path, file] of Object.entries(PAGES)) {
    app.get(path, (req, res) => {
      res.set('Cache-Control', 'no-cache').sendFile(file, { root: PUBLIC_DIR });
    });
  }

  app.use(
    express.static(PUBLIC_DIR, {
      extensions: ['html'],
      maxAge: config.nodeEnv === 'production' ? '1h' : 0,
    }),
  );

  app.use((req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  app.use(apiErrorHandler);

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
