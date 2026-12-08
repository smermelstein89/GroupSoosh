/**
 * Who may create outings.
 *
 * - On the home network (requests from Caddy, ADMIN_PEERS): always.
 * - On the public address: only with the host passcode, set on the Admin page.
 *   A phone that entered it gets a "creator" cookie, so it isn't asked again.
 *   Changing the passcode signs every remembered phone out.
 * - No passcode set: creating is closed on the public address.
 *
 * The passcode is stored as a salted scrypt hash; the creator cookie is an
 * HMAC of that hash with a random server secret, so nothing about it is stored
 * per phone.
 */

import crypto from 'node:crypto';

const PASSCODE_KEY = 'host_passcode';
const SECRET_KEY = 'creator_secret';
const KEYLEN = 32;

export function createHostAccess(db) {
  const q = {
    get: db.prepare('SELECT value FROM settings WHERE key = ?'),
    put: db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ),
    when: db.prepare('SELECT updated_at FROM settings WHERE key = ?'),
  };
  const get = (key) => q.get.get(key)?.value ?? null;

  function secret() {
    let s = get(SECRET_KEY);
    if (!s) {
      s = crypto.randomBytes(32).toString('base64url');
      q.put.run(SECRET_KEY, s, new Date().toISOString());
    }
    return s;
  }

  function creatorToken() {
    const record = get(PASSCODE_KEY);
    if (!record) return null;
    return crypto.createHmac('sha256', secret()).update(record).digest('base64url');
  }

  return {
    passcodeSet() {
      return get(PASSCODE_KEY) !== null;
    },

    passcodeUpdatedAt() {
      return q.when.get(PASSCODE_KEY)?.updated_at ?? null;
    },

    setPasscode(passcode) {
      const salt = crypto.randomBytes(16);
      const hash = crypto.scryptSync(passcode, salt, KEYLEN);
      q.put.run(PASSCODE_KEY, `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`, new Date().toISOString());
    },

    verifyPasscode(passcode) {
      const record = get(PASSCODE_KEY);
      if (!record || typeof passcode !== 'string' || passcode.length > 200) return false;
      const [, salt, hash] = record.split('$');
      const expected = Buffer.from(hash, 'base64url');
      const actual = crypto.scryptSync(passcode, Buffer.from(salt, 'base64url'), expected.length);
      return crypto.timingSafeEqual(actual, expected);
    },

    /** The value for the creator cookie, or null when no passcode is set. */
    creatorToken,

    isCreator(token) {
      const expected = creatorToken();
      if (!expected || typeof token !== 'string' || token.length !== expected.length) return false;
      return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
    },
  };
}
