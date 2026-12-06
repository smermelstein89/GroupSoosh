import crypto from 'node:crypto';

// Room codes avoid look-alikes: no 0/O, no 1/I/L (plan, section 2).
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;

/** A random room code such as K7HQ2M. */
export function newRoomCode() {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET[crypto.randomInt(ROOM_CODE_ALPHABET.length)];
  }
  return code;
}

/** Normalises what someone typed: uppercase, spaces and dashes removed. */
export function normaliseRoomCode(input) {
  return String(input ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
}

export function isRoomCode(code) {
  return code.length === ROOM_CODE_LENGTH && [...code].every((c) => ROOM_CODE_ALPHABET.includes(c));
}

/** Secret token: 32 random bytes, URL-safe. Only its hash is stored. */
export function newToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/** Shape check before touching the database: 32 bytes in base64url is 43 characters. */
export function isToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/** The outing's id in URLs: 12 random bytes, 16 URL-safe characters. Not secret. */
export function newPublicId() {
  return crypto.randomBytes(12).toString('base64url');
}

export function isPublicId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16}$/.test(value);
}

/** SHA-256, hex. What the database stores in place of a token. */
export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * The host's own participant token, derived from the host token.
 * Opening the host link on a new phone can then restore BOTH identities
 * (host and the host's own order) without storing either token.
 */
export function hostParticipantToken(hostToken) {
  return crypto.createHash('sha256').update(`groupsoosh:host-participant:${hostToken}`).digest('base64url');
}
