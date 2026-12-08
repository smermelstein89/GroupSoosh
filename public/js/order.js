// Order: /o/:publicId. Browse the menu (M3), build a private draft with + / −
// and submit it (M4). The draft stays on this phone until Submit.

import { h, render, api, ApiError, pathPart } from './lib.js';
import { loadMembership } from './outing.js';
import { loadDraft, saveDraft, clearDraft, fromOrder, sameOrder, totalQuantity } from './draft.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');
const MAX = 99;

/** Lower-case, accents removed: "Jalapeño" matches "jalapeno". */
const fold = (s) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const state = {
  me: null,
  menu: null,
  round: null, // { id, number, status }
  submitted: null, // the server's order, or null
  draft: new Map(), // itemId -> quantity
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

const locked = () => state.round?.status !== 'open';
const submittedMap = () => fromOrder(state.submitted);
const dirty = () => !sameOrder(state.draft, submittedMap());

function persist() {
  if (!state.round) return;
  // A draft equal to the submission needs no saving: it's rebuilt from the server.
  if (dirty()) saveDraft(publicId, state.me.participantId, state.round.id, state.draft);
  else clearDraft(publicId, state.me.participantId, state.round.id);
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

// --- Bottom bar: count, status, Submit --------------------------------------------------

const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function renderBar() {
  if (!barEl) return;
  const total = totalQuantity(state.draft);
  const changed = dirty();
  let status;
  if (locked()) status = h('span', { class: 'bar__status bar__status--bad' }, 'Ordering is locked');
  else if (state.message) status = h('span', { class: `bar__status bar__status--${state.message.kind}` }, state.message.text);
  else if (!state.submitted) status = h('span', { class: 'bar__status' }, total ? 'Not submitted yet' : 'Tap + to add items');
  else if (changed) status = h('span', { class: 'bar__status bar__status--warn' }, 'Changes not submitted');
  else status = h('span', { class: 'bar__status bar__status--ok' }, `✓ Submitted ${clock(state.submitted.submittedAt)}`);

  // Before the first submit, an empty Submit is allowed: it tells the host "nothing for me".
  const canSubmit = !locked() && !state.busy && (changed || !state.submitted);
  const label = state.busy ? 'Sending…' : state.submitted && !changed ? 'Submitted' : 'Submit';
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
    const res = await api(`/api/outings/${encodeURIComponent(publicId)}/my-order`, {
      method: 'PUT',
      body: { roundId: state.round.id, items },
    });
    clearDraft(publicId, state.me.participantId, state.round.id);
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
    h('div', { class: 'menu-bar' }, search, tabsEl),
    locked() ? h('p', { class: 'alert alert--warn' }, 'The host has locked ordering. Your submitted order stands.') : null,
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
  state.draft = (state.round && loadDraft(publicId, state.me.participantId, state.round.id)) ?? fromOrder(mine.order);
  // Items the host deleted can't be submitted; drop them from the draft.
  const onMenu = new Set(state.menu.categories.flatMap((c) => c.items.map((i) => i.id)));
  for (const id of state.draft.keys()) if (!onMenu.has(id)) state.draft.delete(id);
}

async function refreshAll({ force = false } = {}) {
  const [menu, mine] = await Promise.all([
    api(`/api/outings/${encodeURIComponent(publicId)}/menu`),
    api(`/api/outings/${encodeURIComponent(publicId)}/my-order`),
  ]);
  const menuChanged = force || menu.version !== state.menu?.version;
  const roundChanged = mine.round?.id !== state.round?.id || mine.round?.status !== state.round?.status;
  state.menu = menu;
  if (roundChanged) adoptRound(mine);
  else state.submitted = mine.order;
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
  const [menu, mine] = await Promise.all([
    api(`/api/outings/${encodeURIComponent(publicId)}/menu`),
    api(`/api/outings/${encodeURIComponent(publicId)}/my-order`),
  ]);
  state.menu = menu;
  adoptRound(mine);

  menuArea = h('div', { class: 'stack' });
  barEl = h('div', { class: 'bar', role: 'region', 'aria-label': 'Your order' });
  render(
    main,
    h('p', { class: 'eyebrow' }, `Room ${outing.roomCode}${state.round && state.round.number > 1 ? ` · Round ${state.round.number}` : ''}`),
    h('h1', {}, outing.name),
    h('p', { class: 'muted' }, `${outing.restaurantName} · you’re ${me.displayName}`),
    menuArea,
    h(
      'nav',
      { class: 'stack' },
      h('a', { class: 'button button--block button--secondary', href: `/o/${outing.publicId}/mine` }, 'My order and rejoin link'),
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
