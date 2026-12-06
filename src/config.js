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

  return {
    port,
    host: env.HOST ?? '127.0.0.1',
    dbPath: env.DB_PATH ? path.resolve(env.DB_PATH) : path.resolve('data/groupsoosh.db'),
    baseUrl,
    trustProxy: env.TRUST_PROXY ?? 'loopback',
    nodeEnv,
    cookieSecure,
  };
}
