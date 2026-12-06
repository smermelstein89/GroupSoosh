/**
 * Identity cookies, one pair per outing:
 *   gs_p_<publicId>  participant token (read and submit your own order)
 *   gs_h_<publicId>  host token (all host actions)
 *
 * Secure, HttpOnly and SameSite=Lax; with the API accepting only JSON bodies,
 * that blocks cross-site form attacks without extra tokens (plan, section 2).
 */

const MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days: well past any dinner.

export const participantCookie = (publicId) => `gs_p_${publicId}`;
export const hostCookie = (publicId) => `gs_h_${publicId}`;

/** Parses the Cookie header into a plain object. Malformed pairs are skipped. */
export function parseCookies(header) {
  const out = Object.create(null);
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      // Ignore a value that isn't valid percent-encoding.
    }
  }
  return out;
}

export function setIdentityCookie(res, name, token, { secure }) {
  res.cookie(name, token, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: MAX_AGE_SECONDS * 1000,
  });
}
