// Order: /o/:publicId. Browse the outing's menu by category or search (M3).
// Adding items to an order (+/−, submit) arrives in M4.

import { h, render, api, pathPart } from './lib.js';
import { loadMembership } from './outing.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');

/** Lower-case, accents removed: "Jalapeño" matches "jalapeno". */
const fold = (s) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const state = { menu: null, category: 'all', query: '' };
let listEl;
let tabsEl;
let countEl;

function itemRow(item) {
  return h(
    'li',
    { class: `menu-item${item.isAvailable ? '' : ' menu-item--out'}` },
    item.itemNumber ? h('span', { class: 'menu-item__number' }, item.itemNumber) : null,
    h(
      'div',
      { class: 'menu-item__main' },
      h('p', { class: 'menu-item__name' }, h('span', { class: 'menu-item__label' }, item.name), item.isAvailable ? null : h('span', { class: 'chip chip--muted' }, 'Sold out')),
      item.portion || item.priceCents != null
        ? h(
            'p',
            { class: 'menu-item__meta' },
            [item.portion, item.priceCents != null ? `$${(item.priceCents / 100).toFixed(2)}` : null].filter(Boolean).join(' · '),
          )
        : null,
      item.description ? h('p', { class: 'menu-item__desc' }, item.description) : null,
    ),
  );
}

function renderList() {
  const q = fold(state.query.trim());
  const sections = [];
  let shown = 0;
  for (const cat of state.menu.categories) {
    if (!q && state.category !== 'all' && String(cat.id) !== state.category) continue;
    const items = q
      ? cat.items.filter((i) => fold(i.name).includes(q) || fold(i.itemNumber) === q || fold(cat.name).includes(q))
      : cat.items;
    if (!items.length) continue;
    shown += items.length;
    sections.push(
      h('section', { class: 'menu-section' }, h('h2', { class: 'menu-section__title' }, cat.name), h('ul', { class: 'menu-list' }, items.map(itemRow))),
    );
  }
  render(listEl, sections.length ? sections : h('p', { class: 'muted center' }, q ? `Nothing matches “${state.query.trim()}”.` : 'Nothing here.'));
  countEl.textContent = q ? `${shown} match${shown === 1 ? '' : 'es'}` : '';
  for (const b of tabsEl.children) b.setAttribute('aria-pressed', String(!q && b.dataset.cat === state.category));
}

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
  tabsEl = h('div', { class: 'tabs', role: 'toolbar', 'aria-label': 'Categories' }, tab('all', 'All'), menu.categories.map((c) => tab(String(c.id), c.name)));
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
  const total = menu.categories.reduce((n, c) => n + c.items.length, 0);
  return [
    h('div', { class: 'menu-bar' }, search, tabsEl),
    h('p', { class: 'muted small' }, `${total} items · ordering opens in the next update`),
    countEl,
    listEl,
  ];
}

async function start() {
  const data = await loadMembership(main, publicId);
  if (!data) return;
  const { outing, me } = data;
  state.menu = await api(`/api/outings/${encodeURIComponent(publicId)}/menu`);

  const empty = state.menu.categories.length === 0;
  const menuArea = h('div', { class: 'stack' });
  render(
    main,
    h('p', { class: 'eyebrow' }, `Room ${outing.roomCode}`),
    h('h1', {}, outing.name),
    h('p', { class: 'muted' }, `${outing.restaurantName} · you’re ${me.displayName}`),
    menuArea,
    h(
      'nav',
      { class: 'stack' },
      h('a', { class: 'button button--block button--secondary', href: `/o/${outing.publicId}/mine` }, 'My order and rejoin link'),
      me.isHost ? h('a', { class: 'button button--block button--secondary', href: `/o/${outing.publicId}/host` }, 'Host dashboard') : null,
    ),
  );

  function show() {
    if (state.menu.categories.length === 0) {
      render(
        menuArea,
        h(
          'section',
          { class: 'card stack' },
          h('p', {}, 'The menu isn’t here yet.'),
          me.isHost
            ? h('a', { class: 'button button--block', href: `/o/${outing.publicId}/host/menu` }, 'Add the menu')
            : h('p', { class: 'muted' }, 'The host is adding it. This page updates by itself.'),
        ),
      );
    } else {
      render(menuArea, renderMenu());
      renderList();
    }
  }
  show();

  // Pick up the host's menu edits (sold out, fixes) without a reload.
  setInterval(async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const fresh = await api(`/api/outings/${encodeURIComponent(publicId)}/menu`);
      if (fresh.version === state.menu.version) return;
      const hadMenu = state.menu.categories.length > 0;
      state.menu = fresh;
      if (hadMenu && fresh.categories.length) {
        // Keep the search box and tab; just refresh the list.
        if (state.category !== 'all' && !fresh.categories.some((c) => String(c.id) === state.category)) state.category = 'all';
        const focused = document.activeElement?.type === 'search';
        if (focused) renderList();
        else show();
      } else show();
    } catch {
      // Offline for a moment; try again next tick.
    }
  }, empty ? 5_000 : 20_000);
}

start();
