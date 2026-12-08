/**
 * In-memory rate limits (one app process, so no shared store is needed).
 * Fixed windows per key: simple, and good enough to stop guessing scripts.
 * Restarting the app clears them, which is fine.
 */

import net from 'node:net';

/** Strict limits for a public address (see the plan, section 2). */
export const RULES = {
  // Room codes: any lookup or join attempt, and separately, wrong codes.
  join: { limit: 20, windowMs: 60_000 },
  wrongRoomCode: { limit: 8, windowMs: 15 * 60_000 },
  // New people joining from one IP (a whole table can share restaurant Wi-Fi).
  newParticipant: { limit: 15, windowMs: 60 * 60_000 },
  // Creating outings, and wrong host passcodes.
  createOuting: { limit: 4, windowMs: 60 * 60_000 },
  wrongPasscode: { limit: 5, windowMs: 15 * 60_000 },
  // Host and rejoin links that don't match anything.
  badLink: { limit: 8, windowMs: 15 * 60_000 },
  // Ordering and menu work.
  submit: { limit: 15, windowMs: 60_000 },
  menuPreview: { limit: 30, windowMs: 60_000 },
  menuEdit: { limit: 120, windowMs: 60_000 },
};

export class RateLimitError extends Error {
  constructor(retryAfterSec, message) {
    super(message ?? `Too many tries. Please wait ${retryAfterSec >= 90 ? `${Math.ceil(retryAfterSec / 60)} minutes` : `${retryAfterSec} seconds`} and try again.`);
    this.status = 429;
    this.retryAfterSec = retryAfterSec;
  }
}

export function createRateLimiter({ enabled = true, now = () => Date.now() } = {}) {
  const buckets = new Map(); // "rule:key" -> { count, resetAt }

  function bucket(name, key) {
    const rule = RULES[name];
    const id = `${name}:${key}`;
    const t = now();
    let b = buckets.get(id);
    if (!b || b.resetAt <= t) {
      b = { count: 0, resetAt: t + rule.windowMs };
      buckets.set(id, b);
      if (buckets.size > 50_000) sweep(t);
    }
    return { b, rule, t };
  }

  function sweep(t) {
    for (const [id, b] of buckets) if (b.resetAt <= t) buckets.delete(id);
  }

  const retryAfter = (b, t) => Math.max(1, Math.ceil((b.resetAt - t) / 1000));

  return {
    enabled,
    /** Counts one attempt; throws RateLimitError once over the limit. */
    hit(name, key) {
      if (!enabled) return;
      const { b, rule, t } = bucket(name, key);
      b.count++;
      if (b.count > rule.limit) throw new RateLimitError(retryAfter(b, t));
    },
    /** Throws if this key already used up its failures (doesn't count anything). */
    check(name, key, message) {
      if (!enabled) return;
      const { b, rule, t } = bucket(name, key);
      if (b.count >= rule.limit) throw new RateLimitError(retryAfter(b, t), message);
    },
    /** Records one failure (pair with check). */
    fail(name, key) {
      if (!enabled) return;
      bucket(name, key).b.count++;
    },
  };
}

/**
 * The visitor's IP. Through the Cloudflare tunnel every request comes from
 * cloudflared on 127.0.0.1, and Cloudflare puts the real address in
 * CF-Connecting-IP (it overwrites anything the visitor sends). Through Caddy,
 * Express's trust-proxy setting already gives the real address in req.ip.
 */
export function clientIp(req) {
  const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  const cf = req.get('cf-connecting-ip');
  if ((peer === '127.0.0.1' || peer === '::1') && cf && net.isIP(cf.trim())) return cf.trim();
  return req.ip ?? peer;
}
