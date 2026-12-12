// Shared helpers for every page. No framework, no build step.

/**
 * Creates an element. Text children are set with textContent, never innerHTML,
 * so anything a user typed can't inject markup (plan, section 2).
 *   h('p', { class: 'muted' }, 'Hello ', h('strong', {}, name))
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** Replaces an element's contents. */
export function render(el, ...children) {
  el.replaceChildren();
  for (const child of children.flat(Infinity)) if (child != null && child !== false) el.append(child);
}

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error;
    this.field = body?.field;
  }
}

/**
 * Calls the JSON API. Throws ApiError with the server's message on failure.
 * Returns null for 304 Not Modified (polling with ?since=<version>: nothing changed).
 */
export async function api(path, { method = 'GET', body } = {}) {
  const opts = { method, headers: {}, cache: 'no-store' };
  if (body !== undefined || method !== 'GET') {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body ?? {});
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new ApiError(0, { message: "Can't reach the server. Check your connection and try again." });
  }
  if (res.status === 304) return null;
  const data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** The path segment after a prefix, e.g. pathPart('/o/') on /o/abc/host gives "abc". */
export function pathPart(prefix) {
  const rest = location.pathname.slice(prefix.length);
  return decodeURIComponent(rest.split('/')[0] || '');
}

// --- "My outings" in this browser (plan: saving the host link) ---------------

const STORE_KEY = 'groupsoosh.myOutings';

export function myOutings() {
  try {
    const list = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Adds or updates one outing (matched by publicId), newest first. */
export function rememberOuting(entry) {
  const list = myOutings().filter((o) => o.publicId !== entry.publicId);
  const previous = myOutings().find((o) => o.publicId === entry.publicId) || {};
  list.unshift({ ...previous, ...entry, savedAt: new Date().toISOString() });
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(list.slice(0, 30)));
  } catch {
    // Private browsing can refuse storage; the app still works without the list.
  }
}

export function forgetOuting(publicId) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(myOutings().filter((o) => o.publicId !== publicId)));
  } catch {
    // ignore
  }
}

// --- Small UI pieces ----------------------------------------------------------

/** A read-only link field with a Copy button. */
export function copyField(url, label = 'Copy') {
  const input = h('input', { class: 'copy-field__input', value: url, readonly: true, 'aria-label': 'Link' });
  input.addEventListener('focus', () => input.select());
  const button = h('button', { class: 'button button--small', type: 'button' }, label);
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      input.select();
      document.execCommand?.('copy');
    }
    button.textContent = 'Copied';
    setTimeout(() => (button.textContent = label), 1500);
  });
  return h('div', { class: 'copy-field' }, input, button);
}

export function errorBox(message) {
  return h('p', { class: 'alert alert--bad', role: 'alert' }, message);
}

/** Shows a full-page message with an optional link, for "not found" style states. */
export function pageMessage(main, title, text, link) {
  render(
    main,
    h('h1', {}, title),
    h('p', { class: 'muted' }, text),
    link ? h('p', {}, h('a', { class: 'button', href: link.href }, link.label)) : null,
  );
}

/** "8:14 PM", in the phone's own format. */
export const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function timeAgo(iso) {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
