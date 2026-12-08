import path from 'node:path';

/**
 * Reads settings from environment variables, with safe local defaults.
 * Throws on invalid values so a bad config fails at startup, not mid-dinner.
 */
export function loadConfig(env = process.env) {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }

  let baseUrl = null;
  if (env.BASE_URL) {
    const url = new URL(env.BASE_URL); // throws on a malformed value
    baseUrl = url.origin;
  }

  const nodeEnv = env.NODE_ENV ?? 'development';

  // Identity cookies are Secure in production (the tunnel serves HTTPS).
  // Plain-HTTP local development turns it off; COOKIE_SECURE overrides either way.
  let cookieSecure = nodeEnv === 'production';
  if (env.COOKIE_SECURE !== undefined) {
    if (!['true', 'false'].includes(env.COOKIE_SECURE)) {
      throw new Error(`Invalid COOKIE_SECURE: ${env.COOKIE_SECURE} (use true or false)`);
    }
    cookieSecure = env.COOKIE_SECURE === 'true';
  }

  // The address on the home network (through Caddy), shown next to the public
  // tunnel address on the Share and admin screens. Optional.
  const homeUrl = env.HOME_URL ? new URL(env.HOME_URL).origin : null;

  // The admin page (tunnel on/off) answers only requests whose direct peer is
  // one of these IPs: the home reverse proxy, which also asks for a password.
  // Never list 127.0.0.1 in production: the tunnel connects from there.
  const adminPeers = (env.ADMIN_PEERS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const flag = (name, fallback) => {
    const v = env[name];
    if (v === undefined || v === '') return fallback;
    if (['true', 'on', '1'].includes(v)) return true;
    if (['false', 'off', '0'].includes(v)) return false;
    throw new Error(`Invalid ${name}: ${v} (use true or false)`);
  };
  // Testing only: lets anyone create outings without the host passcode.
  const openCreate = flag('OPEN_CREATE', false);
  // Rate limits are on unless turned off (tests turn them off except where tested).
  const rateLimits = flag('RATE_LIMITS', true);

  const tunnelMetricsUrl = new URL(env.TUNNEL_METRICS_URL ?? 'http://127.0.0.1:20241').origin;

  return {
    port,
    host: env.HOST ?? '127.0.0.1',
    dbPath: env.DB_PATH ? path.resolve(env.DB_PATH) : path.resolve('data/groupsoosh.db'),
    baseUrl,
    trustProxy: env.TRUST_PROXY ?? 'loopback',
    nodeEnv,
    cookieSecure,
    homeUrl,
    adminPeers,
    tunnelUnit: env.TUNNEL_UNIT ?? 'cloudflared-quick.service',
    tunnelMetricsUrl,
    openCreate,
    rateLimits,
  };
}
