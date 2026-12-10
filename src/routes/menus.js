/**
 * M3 menu routes, mounted inside the outing routes so they share the same
 * identity middleware:
 *   POST /api/menu/preview                      anyone: what a paste would import
 *   GET  /api/outings/:publicId/menu            members: the outing's menu
 *   /api/outings/:publicId/host/menu/...        host: edit the outing's copy
 */

import { parseMenuText, summarise } from '../menu-import.js';
import {
  ValidationError,
  cleanCategoryName,
  cleanMenuItem,
  cleanDirection,
  cleanMenuText,
} from '../validate.js';

/** Parses pasted text, or throws a 400 that lists what's wrong. */
export function parseMenuOrThrow(text) {
  const parsed = parseMenuText(cleanMenuText(text));
  if (parsed.errors.length) {
    const first = parsed.errors[0];
    const where = first.line ? `Line ${first.line}: ` : '';
    const more = parsed.errors.length > 1 ? ` (and ${parsed.errors.length - 1} more problems)` : '';
    const err = new ValidationError('menuText', `${where}${first.message}${more}`);
    err.details = summarise(parsed);
    throw err;
  }
  return parsed;
}

function idParam(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) {
    const err = new ValidationError(null, 'Not found.');
    err.status = 404;
    throw err;
  }
  return id;
}

export function registerMenuRoutes({ api, host, requireMember, menus, limiter, clientIp, notModified }) {
  api.post('/menu/preview', (req, res) => {
    limiter.hit('menuPreview', clientIp(req));
    res.json(summarise(parseMenuText(cleanMenuText(req.body?.menuText))));
  });

  // ?since=<version>: 304 when nothing in the outing changed (M5 polling).
  api.get('/outings/:publicId/menu', requireMember, (req, res) => {
    if (notModified(req, res)) return;
    res.json(menus.outingMenu(req.outing));
  });

  // --- Host: the outing's own copy -----------------------------------------------

  const done = (req, res, extra = {}) => res.json({ ok: true, ...extra });

  // Menu changes per outing.
  host.use('/menu', (req, res, next) => {
    if (req.method !== 'GET') limiter.hit('menuEdit', `o${req.outing.id}`);
    next();
  });

  host.get('/menu', (req, res) => {
    res.json(menus.outingMenu(req.outing));
  });

  host.post('/menu/import', (req, res) => {
    const parsed = parseMenuOrThrow(req.body?.menuText);
    menus.importIntoOuting(req.outing, parsed);
    done(req, res, { itemCount: parsed.itemCount, categoryCount: parsed.categories.length });
  });

  host.post('/menu/categories', (req, res) => {
    const { id } = menus.addCategory(req.outing, cleanCategoryName(req.body?.name));
    res.status(201).json({ ok: true, id });
  });

  host.patch('/menu/categories/:categoryId', (req, res) => {
    menus.renameCategory(req.outing, idParam(req.params.categoryId), cleanCategoryName(req.body?.name));
    done(req, res);
  });

  host.post('/menu/categories/:categoryId/move', (req, res) => {
    menus.moveCategory(req.outing, idParam(req.params.categoryId), cleanDirection(req.body?.direction));
    done(req, res);
  });

  host.delete('/menu/categories/:categoryId', (req, res) => {
    menus.deleteCategory(req.outing, idParam(req.params.categoryId));
    done(req, res);
  });

  host.post('/menu/categories/:categoryId/items', (req, res) => {
    const fields = cleanMenuItem(req.body);
    const { id } = menus.addItem(req.outing, idParam(req.params.categoryId), fields);
    res.status(201).json({ ok: true, id });
  });

  host.patch('/menu/items/:itemId', (req, res) => {
    menus.updateItem(req.outing, idParam(req.params.itemId), cleanMenuItem(req.body, { partial: true }));
    done(req, res);
  });

  host.post('/menu/items/:itemId/move', (req, res) => {
    menus.moveItem(req.outing, idParam(req.params.itemId), cleanDirection(req.body?.direction));
    done(req, res);
  });

  host.delete('/menu/items/:itemId', (req, res) => {
    menus.deleteItem(req.outing, idParam(req.params.itemId));
    done(req, res);
  });
}
