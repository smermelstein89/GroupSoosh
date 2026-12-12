/**
 * M2 routes: create outing, join, rejoin and host links, host-only endpoints.
 *
 * Identity always comes from the cookies, resolved by middleware before the
 * route runs. Routes never trust a participant or host id sent by the browser.
 */

import express from 'express';
import QRCode from 'qrcode';
import {
  cleanOutingName,
  cleanRestaurantName,
  cleanDisplayName,
  cleanId,
  cleanOrderItems,
  cleanRoundId,
  cleanRoundNumber,
  ValidationError,
} from '../validate.js';
import {
  normaliseRoomCode,
  isRoomCode,
  isToken,
  isPublicId,
  hashToken,
  hostParticipantToken,
} from '../tokens.js';
import { parseCookies, participantCookie, hostCookie, setIdentityCookie } from '../cookies.js';
import { ServiceError } from '../services/outings.js';
import { registerMenuRoutes, parseMenuOrThrow } from './menus.js';
import { RateLimitError, clientIp } from '../rate-limit.js';

/** Where links and QR codes should point: BASE_URL if set, else the address this request came in on. */
function publicOrigin(req, config) {
  return config.baseUrl ?? `${req.protocol}://${req.get('host')}`;
}

/** Works out who is calling for this outing, from that outing's cookies. */
function identify(req, outing, outings) {
  const cookies = parseCookies(req.headers.cookie);
  const out = { participant: null, participantToken: null, isHost: false, hostToken: null };

  const hToken = cookies[hostCookie(outing.public_id)];
  if (isToken(hToken) && hashToken(hToken) === outing.host_token_hash) {
    out.isHost = true;
    out.hostToken = hToken;
  }

  let pToken = cookies[participantCookie(outing.public_id)];
  // A host whose participant cookie went missing is still the host's participant.
  if (!isToken(pToken) && out.isHost) pToken = hostParticipantToken(out.hostToken);
  if (isToken(pToken)) {
    const p = outings.findParticipantByToken(pToken);
    if (p && p.outing_id === outing.id) {
      out.participant = p;
      out.participantToken = pToken;
    }
  }
  return out;
}

const outingSummary = (o) => ({
  publicId: o.public_id,
  name: o.name,
  restaurantName: o.restaurant_name,
  roomCode: o.room_code,
  status: o.status,
  version: o.version,
});

/**
 * Polling (M5): the page sends ?since=<the version it has>. When the outing
 * hasn't changed since, answer 304 with no body, which makes polling nearly
 * free. Every change to an outing (join, submit, menu edit) bumps its version.
 */
export function notModified(req, res) {
  const since = Number(req.query.since);
  if (req.query.since == null || !Number.isSafeInteger(since) || since !== req.outing.version) return false;
  res.status(304).end();
  return true;
}

const personId = (value) => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : NaN;
};

const CREATOR_COOKIE = 'gs_creator';

/** The TCP peer, ignoring forwarded headers (which a visitor could fake). */
const peerAddress = (req) => (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');

export function outingRoutes({ outings, menus, orders, access, limiter, config, tunnel }) {
  const homePeers = new Set(config.adminPeers);

  /** Creating outings: home network, a remembered phone, or (tests) open. */
  function canCreate(req) {
    if (config.openCreate || homePeers.has(peerAddress(req))) return true;
    return access.isCreator(parseCookies(req.headers.cookie)[CREATOR_COOKIE]);
  }

  function requireCreator(req, res, next) {
    if (canCreate(req)) return next();
    const message = access.passcodeSet()
      ? 'Enter the host passcode to create an outing.'
      : 'Creating outings is turned off here. Set a host passcode on the Admin page (home network) first.';
    res.status(403).json({ error: 'passcode_required', field: 'hostPasscode', message, passcodeSet: access.passcodeSet() });
  }
  const api = express.Router();
  const links = express.Router();
  const cookieOpts = { secure: config.cookieSecure };

  // --- Middleware -----------------------------------------------------------

  // Loads :publicId into req.outing and the caller's identity into req.who.
  api.param('publicId', (req, res, next, publicId) => {
    const outing = isPublicId(publicId) ? outings.findOuting(publicId) : null;
    if (!outing) return res.status(404).json({ error: 'not_found', message: 'Outing not found.' });
    req.outing = outing;
    req.who = identify(req, outing, outings);
    next();
  });

  const requireMember = (req, res, next) => {
    if (req.who.participant || req.who.isHost) return next();
    res.status(401).json({ error: 'not_joined', message: 'Join this outing first.' });
  };

  const requireHost = (req, res, next) => {
    if (req.who.isHost) return next();
    if (req.who.participant) {
      return res.status(403).json({ error: 'host_only', message: 'Only the host can do that.' });
    }
    res.status(401).json({ error: 'not_joined', message: 'Open your host link to manage this outing.' });
  };

  // --- Create ---------------------------------------------------------------

  // --- Who may create outings (host passcode) -------------------------------------

  api.get('/create-access', (req, res) => {
    res.json({ allowed: canCreate(req), passcodeSet: access.passcodeSet() });
  });

  api.post('/create-access', (req, res) => {
    const ip = clientIp(req);
    limiter.check('wrongPasscode', ip, 'Too many wrong passcodes. Please wait 15 minutes and try again.');
    if (!access.passcodeSet()) {
      return res.status(403).json({ error: 'passcode_not_set', message: 'No host passcode is set yet. Set one on the Admin page (home network).' });
    }
    if (!access.verifyPasscode(req.body?.passcode)) {
      limiter.fail('wrongPasscode', ip);
      console.warn(`Wrong host passcode from ${ip}`);
      return res.status(403).json({ error: 'wrong_passcode', field: 'hostPasscode', message: 'That passcode isn’t right.' });
    }
    setIdentityCookie(res, CREATOR_COOKIE, access.creatorToken(), cookieOpts);
    res.json({ allowed: true, passcodeSet: true });
  });

  api.get('/restaurants', requireCreator, (req, res) => {
    res.json({ restaurants: menus.listRestaurants().map(({ id, name, itemCount }) => ({ id, name, itemCount })) });
  });

  api.post('/outings', requireCreator, (req, res) => {
    limiter.hit('createOuting', clientIp(req));
    const body = req.body ?? {};
    const name = cleanOutingName(body.name);
    const hostName = cleanDisplayName(body.hostName);
    let restaurantId = null;
    let restaurantName = null;
    if (body.restaurantId != null) {
      restaurantId = cleanId(body.restaurantId, { field: 'restaurantId', label: 'Restaurant' });
    } else {
      restaurantName = cleanRestaurantName(body.restaurantName);
    }
    // A pasted menu for a new restaurant (M3). Checked before anything is saved.
    const hasMenu = typeof body.menuText === 'string' && body.menuText.trim() !== '';
    if (hasMenu && restaurantId != null) {
      throw new ValidationError('menuText', 'This restaurant already has its menu. Edit it after creating the outing.');
    }
    const menu = hasMenu ? parseMenuOrThrow(body.menuText) : null;

    const created = outings.createOuting({ name, restaurantId, restaurantName, hostName, menu });
    setIdentityCookie(res, hostCookie(created.publicId), created.hostToken, cookieOpts);
    setIdentityCookie(res, participantCookie(created.publicId), created.participantToken, cookieOpts);

    const origin = publicOrigin(req, config);
    res.status(201).json({
      publicId: created.publicId,
      roomCode: created.roomCode,
      name: created.name,
      restaurantName: created.restaurantName,
      // Shown once, so the host can bookmark it. Only its hash is stored.
      hostUrl: `${origin}/h/${created.hostToken}`,
    });
  });

  // --- Join -----------------------------------------------------------------

  // Room codes are the one thing a stranger could guess: every attempt counts,
  // and wrong codes lock that IP out for a while.
  function joinableOuting(req, res) {
    const ip = clientIp(req);
    limiter.hit('join', ip);
    limiter.check('wrongRoomCode', ip, 'Too many wrong room codes. Please wait 15 minutes, or ask the host for the invite link.');
    const code = normaliseRoomCode(req.params.roomCode);
    const outing = isRoomCode(code) ? outings.findJoinableOuting(code) : null;
    if (!outing) {
      limiter.fail('wrongRoomCode', ip);
      res.status(404).json({ error: 'not_found', message: 'No open outing has that room code.' });
      return null;
    }
    return outing;
  }

  api.get('/join/:roomCode', (req, res) => {
    const outing = joinableOuting(req, res);
    if (!outing) return;
    const who = identify(req, outing, outings);
    res.json({
      outing: { publicId: outing.public_id, name: outing.name, restaurantName: outing.restaurant_name },
      // Same phone coming back: the page skips the name form (requirement R4).
      alreadyJoined: Boolean(who.participant),
    });
  });

  api.post('/join/:roomCode', (req, res) => {
    const outing = joinableOuting(req, res);
    if (!outing) return;
    const who = identify(req, outing, outings);
    if (who.participant) {
      return res.json({ publicId: outing.public_id, displayName: who.participant.display_name, alreadyJoined: true });
    }
    const displayName = cleanDisplayName(req.body?.displayName);
    limiter.hit('newParticipant', clientIp(req));
    const { token } = outings.join(outing, displayName);
    setIdentityCookie(res, participantCookie(outing.public_id), token, cookieOpts);
    res.status(201).json({ publicId: outing.public_id, displayName, alreadyJoined: false });
  });

  // --- Member endpoints -----------------------------------------------------

  api.get('/outings/:publicId', requireMember, (req, res) => {
    const { participant, participantToken, isHost, hostToken } = req.who;
    const origin = publicOrigin(req, config);
    res.json({
      outing: outingSummary(req.outing),
      me: {
        participantId: participant?.id ?? null,
        displayName: participant?.display_name ?? null,
        isHost,
        rejoinUrl: participantToken && !isHost ? `${origin}/r/${participantToken}` : null,
        hostUrl: isHost ? `${origin}/h/${hostToken}` : null,
      },
    });
  });

  // --- My order (M4) -------------------------------------------------------------
  // The participant is always the cookie's; nothing in the body says whose order it is.

  const requireParticipant = (req, res, next) => {
    if (req.who.participant) return next();
    res.status(401).json({ error: 'not_joined', message: 'Join this outing first.' });
  };

  api.get('/outings/:publicId/my-order', requireParticipant, (req, res) => {
    res.json(orders.myOrder(req.outing, req.who.participant));
  });

  api.put('/outings/:publicId/my-order', requireParticipant, (req, res) => {
    limiter.hit('submit', `p${req.who.participant.id}`);
    const items = cleanOrderItems(req.body?.items);
    const roundId = cleanRoundId(req.body?.roundId);
    res.json(orders.submit(req.outing, req.who.participant, { roundId, items }));
  });

  // --- The table's combined sheet (M5) ------------------------------------------
  // Everyone at the table can see it (owner's decision at M5): submitted
  // orders only, never drafts. The host polls every 4 s, others every 15 s.

  api.get('/outings/:publicId/sheet', requireMember, (req, res) => {
    if (notModified(req, res)) return;
    // ?round=<number> shows an earlier round (M6); without it, the current one.
    const roundNumber = cleanRoundNumber(req.query.round);
    res.json({ ...orders.sheet(req.outing, { roundNumber }), meId: req.who.participant?.id ?? null, isHost: req.who.isHost });
  });

  // --- Host-only endpoints (every one goes through requireHost) --------------

  // Joined, or submitted (when, and how many pieces) for the current round.
  function withStatus(outing, participants) {
    const status = orders.submissionStatus(outing);
    return participants.map((p) => {
      const s = status.get(p.id);
      return s ? { ...p, status: 'submitted', submittedAt: s.submittedAt, quantity: s.quantity } : p;
    });
  }

  const host = express.Router({ mergeParams: true });
  api.use('/outings/:publicId/host', requireHost, host);

  host.get('/', (req, res) => {
    res.json({
      outing: outingSummary(req.outing),
      participants: withStatus(req.outing, outings.listParticipants(req.outing)),
    });
  });

  /**
   * The addresses this outing can be reached on, best first:
   *   public  BASE_URL, or the tunnel's current trycloudflare address (works anywhere)
   *   home    HOME_URL, through the home reverse proxy (home Wi-Fi only)
   *   current the address this request came in on, when neither is known (local dev)
   */
  async function reachableOrigins(req) {
    let tunnelState = { state: 'unknown', publicUrl: null };
    try {
      tunnelState = await tunnel.status();
    } catch {
      // Status is informational here; sharing still works without it.
    }
    const origins = [];
    const publicUrl = config.baseUrl ?? tunnelState.publicUrl;
    if (publicUrl) origins.push({ kind: 'public', origin: publicUrl });
    if (config.homeUrl) origins.push({ kind: 'home', origin: config.homeUrl });
    if (origins.length === 0) origins.push({ kind: 'current', origin: publicOrigin(req, config) });
    return { tunnel: tunnelState, origins };
  }

  host.get('/share', async (req, res) => {
    const { tunnel: t, origins } = await reachableOrigins(req);
    const code = req.outing.room_code;
    res.json({
      roomCode: code,
      tunnel: { state: t.state, usesTunnel: !config.baseUrl },
      links: origins.map(({ kind, origin }) => ({
        kind,
        inviteUrl: `${origin}/j/${code}`,
        hostUrl: `${origin}/h/${req.who.hostToken}`,
      })),
    });
  });

  // ?for=public|home|current picks which invite link the QR opens; default: the best one.
  host.get('/qr.svg', async (req, res) => {
    const { origins } = await reachableOrigins(req);
    const wanted = typeof req.query.for === 'string' ? req.query.for : origins[0].kind;
    const match = origins.find((o) => o.kind === wanted);
    if (!match) return res.status(404).json({ error: 'not_found', message: 'That link is not available right now.' });
    const inviteUrl = `${match.origin}/j/${req.outing.room_code}`;
    const svg = await QRCode.toString(inviteUrl, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  });

  // --- Lock, unlock, next round (M6) ------------------------------------------------
  // The body names the round the host was looking at; see changeRound().

  for (const [path, action] of [['lock', 'lockRound'], ['unlock', 'unlockRound'], ['next', 'nextRound']]) {
    host.post(`/round/${path}`, (req, res) => {
      const roundId = cleanId(req.body?.roundId, { field: 'roundId', label: 'Round' });
      res.json({ round: orders[action](req.outing, roundId) });
    });
  }

  // --- People without a phone, and changing someone's order (M5) --------------------

  host.post('/participants', (req, res) => {
    limiter.hit('newParticipant', clientIp(req));
    const displayName = cleanDisplayName(req.body?.displayName);
    const added = outings.addWithoutPhone(req.outing, displayName);
    res.status(201).json({ id: added.participantId, displayName: added.displayName });
  });

  host.get('/participants/:participantId/order', (req, res) => {
    const p = outings.participantInOuting(req.outing, personId(req.params.participantId));
    res.json({
      person: { id: p.id, displayName: p.display_name, isHost: p.is_host === 1, addedByHost: p.added_by_host === 1 },
      ...orders.myOrder(req.outing, p),
    });
  });

  // The person comes from the path, checked against this outing; the host from the cookie.
  host.put('/participants/:participantId/order', (req, res) => {
    const p = outings.participantInOuting(req.outing, personId(req.params.participantId));
    limiter.hit('submit', `p${p.id}`);
    const items = cleanOrderItems(req.body?.items);
    const roundId = cleanRoundId(req.body?.roundId);
    const byHost = p.id !== req.who.participant?.id;
    res.json(orders.submit(req.outing, p, { roundId, items, byHost }));
  });

  host.post('/participants/:participantId/rejoin-link', (req, res) => {
    const participantId = Number(req.params.participantId);
    if (!Number.isSafeInteger(participantId) || participantId < 1) {
      return res.status(404).json({ error: 'not_found', message: 'That person is not in this outing.' });
    }
    const { token, displayName } = outings.newRejoinToken(req.outing, participantId);
    res.json({ displayName, rejoinUrl: `${publicOrigin(req, config)}/r/${token}` });
  });

  registerMenuRoutes({ api, host, requireMember, menus, limiter, clientIp, notModified });

  // --- Link redirects ---------------------------------------------------------

  const linkNotValid = (res, what) =>
    res
      .status(404)
      .type('text/plain')
      .send(`This ${what} isn't valid any more. Ask the host for a new one, or join again with the room code.`);

  // Bad links count as failures per IP, so tokens can't be guessed (they're 256-bit anyway).
  function linkGuard(req, res) {
    try {
      limiter.check('badLink', clientIp(req));
      return true;
    } catch (err) {
      res.status(429).set('Retry-After', String(err.retryAfterSec)).type('text/plain').send(err.message);
      return false;
    }
  }

  // Host link: sets the host cookie (and the host's own participant cookie), then opens the dashboard.
  links.get('/h/:token', (req, res) => {
    if (!linkGuard(req, res)) return;
    const { token } = req.params;
    const outing = isToken(token) ? outings.findOutingByHostToken(token) : null;
    if (!outing) {
      limiter.fail('badLink', clientIp(req));
      return linkNotValid(res, 'host link');
    }
    setIdentityCookie(res, hostCookie(outing.public_id), token, cookieOpts);
    setIdentityCookie(res, participantCookie(outing.public_id), hostParticipantToken(token), cookieOpts);
    res.set('Cache-Control', 'no-store').redirect(302, `/o/${outing.public_id}/host`);
  });

  // Rejoin link: sets the participant cookie, then opens the outing.
  links.get('/r/:token', (req, res) => {
    if (!linkGuard(req, res)) return;
    const { token } = req.params;
    const participant = isToken(token) ? outings.findParticipantByToken(token) : null;
    const outing = participant ? outings.findOutingById(participant.outing_id) : null;
    if (!outing) {
      limiter.fail('badLink', clientIp(req));
      return linkNotValid(res, 'rejoin link');
    }
    setIdentityCookie(res, participantCookie(outing.public_id), token, cookieOpts);
    res.set('Cache-Control', 'no-store').redirect(302, `/o/${outing.public_id}`);
  });

  return { api, links };
}

/** Turns validation and service errors into JSON responses; anything else falls through. */
export function apiErrorHandler(err, req, res, next) {
  if (err instanceof RateLimitError) {
    console.warn(`Rate limited ${req.method} ${req.path} from ${clientIp(req)}`);
    return res.status(429).set('Retry-After', String(err.retryAfterSec)).json({ error: 'rate_limited', message: err.message });
  }
  if (err instanceof ValidationError) {
    const status = err.status ?? 400;
    if (status === 404) return res.status(404).json({ error: 'not_found', message: err.message });
    return res.status(status).json({ error: 'invalid', field: err.field, message: err.message, details: err.details });
  }
  if (err instanceof ServiceError) {
    return res.status(err.status).json({ error: err.code, message: err.message });
  }
  next(err);
}
