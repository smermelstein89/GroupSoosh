// Order: /o/:publicId. Browse the menu (M3), build a private draft with + / −
// and submit it (M4). The draft stays on this phone until Submit.
//
// The same page at /o/:publicId/host/order/:participantId is the host ordering
// for someone else (M5): a person without a phone, or a change to anyone's
// order. It talks to the host endpoints and keeps its own draft.

import { h, render, api, ApiError, pathPart, pageMessage, clock } from './lib.js';
import { loadMembership } from './outing.js';
import { loadDraft, saveDraft, clearDraft, fromOrder, sameOrder, totalQuantity } from './draft.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');
const MAX = 99;
const forMatch = location.pathname.match(/\/host\/order\/(\d+)\/?$/);
const forId = forMatch ? Number(forMatch[1]) : null; // ordering for this person (host only)
const base = `/api/outings/${encodeURIComponent(publicId)}`;
const orderUrl = forId ? `${base}/host/participants/${forId}/order` : `${base}/my-order`;
// Drafts are per person and per phone; the host's draft for someone else is kept apart.
const draftOwner = () => (forId ? `for${forId}` : state.me.participantId);

/** Lower-case, accents removed: "Jalapeño" matches "jalapeno". */
const fold = (s) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const state = {
  me: null,
  menu: null,
  round: null, // { id, number, status }
  submitted: null, // the server's order, or null
  draft: new Map(), // itemId -> quantity
  unsent: false, // locked with edits that were never submitted (still saved on this phone)
  category: 'all',
  query: '',
  busy: false,
  message: null, // { kind, text }
};

let listEl;
let tabsEl;
let countEl;
let barEl;
let menuArea;
let eyebrowEl;
let roomCode = '';

const locked = () => state.round?.status !== 'open';
const submittedMap = () => fromOrder(state.submitted);
const dirty = () => !sameOrder(state.draft, submittedMap());

function persist() {
  if (!state.round) return;
  // A draft equal to the submission needs no saving: it's rebuilt from the server.
  if (dirty()) saveDraft(publicId, draftOwner(), state.round.id, state.draft);
  else clearDraft(publicId, draftOwner(), state.round.id);
}

function setQuantity(item, quantity) {
  const q = Math.max(0, Math.min(MAX, quantity));
  if (q === 0) state.draft.delete(item.id);
  else state.draft.set(item.id, q);
  state.message = null;
  persist();
  renderList();
  renderBar();
}

// --- Item rows ---------------------------------------------------------------------

function stepper(item) {
  const q = state.draft.get(item.id) ?? 0;
  const disabled = locked() || state.busy;
  // A sold-out item can be reduced but not added to.
  const canAdd = !disabled && q < MAX && (item.isAvailable || q < (submittedMap().get(item.id) ?? 0));
  if (q === 0) {
    return h(
      'div',
      { class: 'stepper' },
      h('button', { class: 'stepper__add', type: 'button', disabled: !canAdd, 'aria-label': `Add ${item.name}`, onclick: () => setQuantity(item, 1) }, '+'),
    );
  }
  return h(
    'div',
    { class: 'stepper stepper--on' },
    h('button', { class: 'stepper__btn', type: 'button', disabled, 'aria-label': `One less ${item.name}`, onclick: () => setQuantity(item, q - 1) }, '−'),
    h('span', { class: 'stepper__qty', 'aria-live': 'polite', 'aria-label': `${q} ${item.name}` }, String(q)),
    h('button', { class: 'stepper__btn', type: 'button', disabled: !canAdd, 'aria-label': `One more ${item.name}`, onclick: () => setQuantity(item, q + 1) }, '+'),
  );
}

function itemRow(item) {
  const q = state.draft.get(item.id) ?? 0;
  return h(
    'li',
    { class: `menu-item${item.isAvailable ? '' : ' menu-item--out'}${q ? ' menu-item--picked' : ''}` },
    item.itemNumber ? h('span', { class: 'menu-item__number' }, item.itemNumber) : null,
    h(
      'div',
      { class: 'menu-item__main' },
      h('p', { class: 'menu-item__name' }, h('span', { class: 'menu-item__label' }, item.name), item.isAvailable ? null : h('span', { class: 'chip chip--muted' }, 'Sold out')),
      item.portion || item.priceCents != null
        ? h('p', { class: 'menu-item__meta' }, [item.portion, item.priceCents != null ? `$${(item.priceCents / 100).toFixed(2)}` : null].filter(Boolean).join(' · '))
        : null,
      item.description ? h('p', { class: 'menu-item__desc' }, item.description) : null,
    ),
    stepper(item),
  );
}

function renderList() {
  const q = fold(state.query.trim());
  const picked = state.category === 'picked';
  const sections = [];
  let shown = 0;
  for (const cat of state.menu.categories) {
    if (!q && !picked && state.category !== 'all' && String(cat.id) !== state.category) continue;
    let items = cat.items;
    if (q) items = items.filter((i) => fold(i.name).includes(q) || fold(i.itemNumber) === q || fold(cat.name).includes(q));
    else if (picked) items = items.filter((i) => state.draft.has(i.id));
    if (!items.length) continue;
    shown += items.length;
    sections.push(h('section', { class: 'menu-section' }, h('h2', { class: 'menu-section__title' }, cat.name), h('ul', { class: 'menu-list' }, items.map(itemRow))));
  }
  const empty = q ? `Nothing matches “${state.query.trim()}”.` : picked ? 'Nothing picked yet. Tap + on anything you want.' : 'Nothing here.';
  render(listEl, sections.length ? sections : h('p', { class: 'muted center' }, empty));
  countEl.textContent = q ? `${shown} match${shown === 1 ? '' : 'es'}` : '';
  for (const b of tabsEl.children) {
    b.setAttribute('aria-pressed', String(!q && b.dataset.cat === state.category));
    if (b.dataset.cat === 'picked') b.textContent = `Picked${state.draft.size ? ` (${totalQuantity(state.draft)})` : ''}`;
  }
}

// --- Locked (M6) ------------------------------------------------------------------------

/** What the lock means for this person: what stands, and what never went in. */
function lockedText() {
  const round = `Round ${state.round.number} is locked`;
  if (forId) return 'Unlock it on the host dashboard to change this order.';
  if (state.submitted) {
    return state.unsent
      ? `${round}. Your submitted order stands, but your later changes were not sent.`
      : `${round}. Your submitted order stands.`;
  }
  return state.unsent
    ? `${round}, and your order was never submitted. Ask the host to unlock it if you still want it.`
    : `${round}. Look around the menu; you can order when the next round starts.`;
}

const lockedBanner = () =>
  h('div', { class: 'alert locked', role: 'status' }, h('p', { class: 'locked__title' }, 'Locked'), h('p', {}, lockedText()));

function renderEyebrow() {
  const { round } = state;
  eyebrowEl.textContent = [`Room ${roomCode}`, round && round.number > 1 ? `Round ${round.number}` : null].filter(Boolean).join(' · ');
}

// --- Bottom bar: count, status, Submit --------------------------------------------------

function renderBar() {
  if (!barEl) return;
  const total = totalQuantity(state.draft);
  const changed = dirty();
  let status;
  if (locked()) status = h('span', { class: 'bar__status bar__status--bad' }, state.submitted ? 'Locked · your order is in' : 'Locked · nothing submitted');
  else if (state.message) status = h('span', { class: `bar__status bar__status--${state.message.kind}` }, state.message.text);
  else if (!state.submitted) status = h('span', { class: 'bar__status' }, total ? 'Not submitted yet' : 'Tap + to add items');
  else if (changed) status = h('span', { class: 'bar__status bar__status--warn' }, 'Changes not submitted');
  else status = h('span', { class: 'bar__status bar__status--ok' }, `✓ Submitted ${clock(state.submitted.submittedAt)}`);

  // Before the first submit, an empty Submit is allowed: it tells the host "nothing for me".
  const canSubmit = !locked() && !state.busy && (changed || !state.submitted);
  const label = locked() ? 'Locked' : state.busy ? 'Sending…' : state.submitted && !changed ? 'Submitted' : 'Submit';
  render(
    barEl,
    h(
      'div',
      { class: 'bar__inner' },
      h('div', { class: 'bar__text' }, h('span', { class: 'bar__count' }, `${total} item${total === 1 ? '' : 's'}`), status),
      h('button', { class: 'button', type: 'button', disabled: !canSubmit, onclick: submitOrder }, label),
    ),
  );
}

async function submitOrder() {
  if (state.draft.size === 0 && !confirm('Submit an empty order? That tells the host you want nothing this round.')) return;
  state.busy = true;
  state.message = null;
  renderBar();
  renderList();
  try {
    const items = [...state.draft].map(([itemId, quantity]) => ({ itemId, quantity }));
    const res = await api(orderUrl, {
      method: 'PUT',
      body: { roundId: state.round.id, items },
    });
    clearDraft(publicId, draftOwner(), state.round.id);
    state.round = res.round;
    state.submitted = res.order;
    state.draft = fromOrder(res.order);
  } catch (err) {
    state.message = { kind: 'bad', text: err.message };
    if (err instanceof ApiError && err.status === 409) await refreshAll({ force: true });
  } finally {
    state.busy = false;
    renderBar();
    renderList();
  }
}

// --- Menu area -------------------------------------------------------------------------------

function renderMenu() {
  const { menu } = state;
  const tab = (id, label) =>
    h(
      'button',
      {
        class: 'tab',
        type: 'button',
        'data-cat': id,
        onclick: () => {
          state.category = id;
          state.query = '';
          search.value = '';
          renderList();
          window.scrollTo({ top: listEl.offsetTop - 140 });
        },
      },
      label,
    );
  tabsEl = h(
    'div',
    { class: 'tabs', role: 'toolbar', 'aria-label': 'Categories' },
    tab('all', 'All'),
    tab('picked', 'Picked'),
    menu.categories.map((c) => tab(String(c.id), c.name)),
  );
  const search = h('input', {
    class: 'input',
    type: 'search',
    placeholder: 'Search by name or number',
    'aria-label': 'Search the menu',
    enterkeyhint: 'search',
    oninput: () => {
      state.query = search.value;
      renderList();
    },
  });
  search.value = state.query;
  countEl = h('p', { class: 'muted small', 'aria-live': 'polite' });
  listEl = h('div', { class: 'stack' });
  return [
    locked() ? lockedBanner() : null,
    h('div', { class: 'menu-bar' }, search, tabsEl),
    countEl,
    listEl,
  ];
}

function show() {
  if (state.menu.categories.length === 0) {
    barEl.hidden = true;
    render(
      menuArea,
      h(
        'section',
        { class: 'card stack' },
        h('p', {}, 'The menu isn’t here yet.'),
        state.me.isHost
          ? h('a', { class: 'button button--block', href: `/o/${publicId}/host/menu` }, 'Add the menu')
          : h('p', { class: 'muted' }, 'The host is adding it. This page updates by itself.'),
      ),
    );
    return;
  }
  barEl.hidden = false;
  render(menuArea, renderMenu());
  renderList();
  renderBar();
}

/** Starts the draft for the current round: the saved one, else the submission. */
function adoptRound(mine) {
  state.round = mine.round;
  state.submitted = mine.order;
  const saved = state.round && loadDraft(publicId, draftOwner(), state.round.id);
  // Locked: show what was submitted, since that's what the table gets. Unsent
  // edits stay saved on this phone and come back if the host unlocks.
  state.unsent = Boolean(locked() && saved && !sameOrder(saved, submittedMap()));
  state.draft = locked() ? submittedMap() : (saved ?? submittedMap());
  // Items the host deleted can't be submitted; drop them from the draft.
  const onMenu = new Set(state.menu.categories.flatMap((c) => c.items.map((i) => i.id)));
  for (const id of state.draft.keys()) if (!onMenu.has(id)) state.draft.delete(id);
}

/** The host changed this person's submitted order from the dashboard (M5). */
function hostChangeNotice(order) {
  if (forId || !order?.editedByHostAt) return null;
  return { kind: 'warn', text: `The host changed your order at ${clock(order.editedByHostAt)}` };
}

async function refreshAll({ force = false } = {}) {
  // ?since: the server answers 304 (null here) when nothing in the outing changed.
  const menu = await api(`${base}/menu${force || !state.menu ? '' : `?since=${state.menu.version}`}`);
  if (!menu) return;
  const mine = await api(orderUrl);
  const menuChanged = force || menu.version !== state.menu?.version;
  const roundChanged = mine.round?.id !== state.round?.id || mine.round?.status !== state.round?.status;
  state.menu = menu;
  if (roundChanged) {
    const before = state.round;
    adoptRound(mine);
    state.message = null;
    if (!locked() && before) {
      const text = state.round.number > before.number ? `Round ${state.round.number} is open` : 'Ordering is open again';
      state.message = { kind: 'ok', text };
    }
    renderEyebrow();
  }
  else if ((mine.order?.revision ?? 0) !== (state.submitted?.revision ?? 0)) {
    // The submission changed somewhere else (the host, or this person on another
    // phone). A draft with no unsent edits follows it; unsent edits are kept.
    const hadEdits = dirty() || state.unsent;
    state.submitted = mine.order;
    if (!hadEdits) {
      state.draft = fromOrder(mine.order);
      clearDraft(publicId, draftOwner(), state.round.id);
    }
    state.message = hostChangeNotice(mine.order) ?? state.message;
    renderList();
    renderBar();
  } else state.submitted = mine.order;
  if (!menuChanged && !roundChanged) return;
  if (document.activeElement?.type === 'search' && !roundChanged) {
    renderList();
    renderBar();
  } else show();
}

async function start() {
  const data = await loadMembership(main, publicId);
  if (!data) return;
  const { outing, me } = data;
  state.me = me;
  roomCode = outing.roomCode;
  if (forId) {
    if (!me.isHost) {
      return pageMessage(main, 'Host only', 'Only the host can order for someone else.', { href: `/o/${outing.publicId}`, label: 'My order' });
    }
    if (forId === me.participantId) return location.replace(`/o/${outing.publicId}`);
  }
  let menu;
  let mine;
  try {
    [menu, mine] = await Promise.all([api(`${base}/menu`), api(orderUrl)]);
  } catch (err) {
    return pageMessage(main, 'Can’t open this order', err.message, { href: forId ? `/o/${outing.publicId}/host` : '/', label: forId ? 'Host dashboard' : 'Home' });
  }
  state.menu = menu;
  adoptRound(mine);
  if (!dirty()) state.message = hostChangeNotice(mine.order);
  const person = mine.person;

  menuArea = h('div', { class: 'stack' });
  eyebrowEl = h('p', { class: 'eyebrow' });
  renderEyebrow();
  barEl = h('div', { class: 'bar', role: 'region', 'aria-label': 'Your order' });
  render(
    main,
    forId ? h('p', {}, h('a', { class: 'back', href: `/o/${outing.publicId}/host` }, '← Host dashboard')) : null,
    eyebrowEl,
    h('h1', {}, forId ? `Ordering for ${person.displayName}` : outing.name),
    forId
      ? h('p', { class: 'alert alert--warn' }, person.addedByHost
          ? `${person.displayName} has no phone here. What you submit is their order.`
          : `This changes ${person.displayName}’s submitted order. They’ll see that you changed it.`)
      : h('p', { class: 'muted' }, `${outing.restaurantName} · you’re ${me.displayName}`),
    menuArea,
    h(
      'nav',
      { class: 'stack' },
      forId ? null : h('a', { class: 'button button--block button--secondary', href: `/o/${outing.publicId}/table` }, 'See the table’s order'),
      forId ? null : h('a', { class: 'button button--block button--secondary', href: `/o/${outing.publicId}/mine` }, 'My order and rejoin link'),
      me.isHost ? h('a', { class: 'button button--block button--secondary', href: `/o/${outing.publicId}/host` }, 'Host dashboard') : null,
    ),
    barEl,
  );
  document.body.classList.add('has-bar');
  show();

  // Participants poll every 15 s (plan, section 3): menu fixes, sold out, a lock.
  setInterval(() => {
    if (document.visibilityState !== 'visible' || state.busy) return;
    refreshAll().catch(() => {});
  }, 15_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !state.busy) refreshAll().catch(() => {});
  });
}

start();
