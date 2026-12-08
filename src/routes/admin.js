/**
 * Admin: turn the public tunnel on and off, and see both addresses.
 *
 * Reachable only when the request's direct peer is listed in ADMIN_PEERS, which
 * in production is the home reverse proxy (Caddy). Caddy asks for a password
 * first, and the container firewall lets nothing else reach the app's port.
 * Requests through the public tunnel come from 127.0.0.1 and get a plain 404,
 * as does everyone else, so the page's existence isn't advertised.
 */

import express from 'express';
import { fileURLToPath } from 'node:url';
import { TUNNEL_ACTIONS } from '../tunnel.js';
import { parseMenuOrThrow } from './menus.js';
import { ValidationError } from '../validate.js';

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));

/** The TCP peer's address, ignoring X-Forwarded-For (which a client could fake). */
function peerAddress(req) {
  const addr = req.socket.remoteAddress ?? '';
  return addr.startsWith('::ffff:') ? addr.slice(7) : addr;
}

export function adminRoutes({ config, tunnel, menus, access }) {
  const allowed = new Set(config.adminPeers);

  const onlyAdminPeers = (req, res, next) => {
    if (allowed.has(peerAddress(req))) return next();
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'not_found' });
    res.status(404).type('text/plain').send('Not found');
  };

  const router = express.Router();
  router.use(['/admin', '/api/admin'], onlyAdminPeers);

  router.get('/admin', (req, res) => {
    res.set('Cache-Control', 'no-store').sendFile('admin.html', { root: PUBLIC_DIR });
  });

  router.get('/api/admin/tunnel', async (req, res) => {
    const status = await tunnel.status();
    res.set('Cache-Control', 'no-store').json({
      state: status.state,
      publicUrl: status.publicUrl,
      homeUrl: config.homeUrl,
      // With BASE_URL (own domain, M7) the tunnel is no longer the public address.
      baseUrl: config.baseUrl,
    });
  });

  router.post('/api/admin/tunnel', async (req, res) => {
    const action = req.body?.action;
    if (!TUNNEL_ACTIONS.has(action)) {
      return res.status(400).json({ error: 'invalid', field: 'action', message: 'Use start, stop or restart.' });
    }
    try {
      await tunnel.control(action);
    } catch (err) {
      console.error(`Tunnel ${action} failed:`, err.message);
      return res.status(502).json({ error: 'tunnel_failed', message: `Couldn't ${action} the tunnel: ${err.message}` });
    }
    console.log(`Tunnel ${action} requested from the admin page`);
    res.status(202).json({ ok: true, action });
  });

  // --- Host passcode: who may create outings on the public address ---------------

  router.get('/api/admin/host-passcode', (req, res) => {
    res.json({ set: access.passcodeSet(), updatedAt: access.passcodeUpdatedAt() });
  });

  router.put('/api/admin/host-passcode', (req, res) => {
    const passcode = req.body?.passcode;
    if (typeof passcode !== 'string' || [...passcode].length < 6 || [...passcode].length > 64) {
      throw new ValidationError('passcode', 'Use 6 to 64 characters.');
    }
    access.setPasscode(passcode);
    console.log('Host passcode changed from the admin page');
    res.json({ set: true, updatedAt: access.passcodeUpdatedAt() });
  });

  // --- Saved restaurants and menus (M3) ------------------------------------------
  // Replacing or deleting a saved menu never changes an existing outing's copy.

  const restaurantId = (value) => {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1) {
      const err = new ValidationError(null, 'That restaurant no longer exists.');
      err.status = 404;
      throw err;
    }
    return id;
  };

  router.get('/api/admin/restaurants', (req, res) => {
    res.json({ restaurants: menus.listRestaurants() });
  });

  router.get('/api/admin/restaurants/:id/menu', (req, res) => {
    res.json(menus.restaurantMenu(restaurantId(req.params.id)));
  });

  router.put('/api/admin/restaurants/:id/menu', (req, res) => {
    const id = restaurantId(req.params.id);
    const parsed = parseMenuOrThrow(req.body?.menuText);
    menus.replaceRestaurantMenu(id, parsed);
    console.log(`Saved menu replaced for restaurant ${id}: ${parsed.itemCount} items`);
    res.json({ ok: true, itemCount: parsed.itemCount, categoryCount: parsed.categories.length });
  });

  router.delete('/api/admin/restaurants/:id', (req, res) => {
    const id = restaurantId(req.params.id);
    menus.deleteRestaurant(id);
    console.log(`Restaurant ${id} deleted from the admin page`);
    res.json({ ok: true });
  });

  return router;
}
