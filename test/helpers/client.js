/**
 * A tiny HTTP client with its own cookie jar: one instance = one phone/browser.
 * Redirects are not followed, so tests can check them.
 */
export function makeClient(baseUrl) {
  const jar = new Map();

  function store(res) {
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === '';
      if (expired) jar.delete(name);
      else jar.set(name, value);
    }
  }

  async function request(method, path, { json, headers = {} } = {}) {
    const h = { ...headers };
    if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let body;
    if (json !== undefined) {
      h['content-type'] = 'application/json';
      body = JSON.stringify(json);
    }
    const res = await fetch(baseUrl + path, { method, headers: h, body, redirect: 'manual' });
    store(res);
    const type = res.headers.get('content-type') ?? '';
    const data = type.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data };
  }

  return {
    jar,
    get: (path, opts) => request('GET', path, opts),
    post: (path, json, opts) => request('POST', path, { ...opts, json }),
    raw: request,
  };
}

/** Path part of an absolute URL returned by the API. */
export const pathOf = (url) => new URL(url).pathname;
