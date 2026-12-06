// Menu editor: /o/:publicId/host/menu (host only).
// Edits this outing's own copy of the menu: fixes, sold out, additions, order.
// The restaurant's saved menu is not changed (that's on the Admin page).

import { h, render, api, ApiError, pathPart, pageMessage } from './lib.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');
const base = `/api/outings/${encodeURIComponent(publicId)}/host/menu`;

let menu = null;
let outing = null;
let editing = null; // { itemId } or { newIn: categoryId }
let notice = null; // { kind: 'bad' | 'ok', text }

const money = (cents) => (cents == null ? '' : (cents / 100).toFixed(2));

/** "8.5", "$8.50" → 850; "" → null; otherwise undefined. */
function toCents(text) {
  const s = text.trim().replace(/^\$\s*/, '');
  if (s === '') return null;
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(s)) return undefined;
  const [w, f = ''] = s.split('.');
  return Number(w) * 100 + Number(f.padEnd(2, '0'));
}

async function act(fn, okText) {
  try {
    await fn();
    notice = okText ? { kind: 'ok', text: okText } : null;
    await reload();
  } catch (err) {
    notice = { kind: 'bad', text: err.message };
    draw();
  }
}

async function reload() {
  menu = await api(base);
  draw();
}

// --- Paste box (empty menu, or replacing it) --------------------------------------

function pasteBox({ replacing }) {
  const textarea = h('textarea', {
    class: 'input textarea',
    rows: '8',
    spellcheck: 'false',
    'aria-label': 'Pasted menu',
    placeholder:
      'Paste from a spreadsheet (Type, Menu item, Portion columns), or one item per line:\n\nSashimi:\nSalmon | 1 piece\nTuna | 1 piece',
  });
  const preview = h('p', { class: 'hint', 'aria-live': 'polite' });
  const button = h('button', { class: 'button button--block', type: 'button', disabled: true }, replacing ? 'Replace the menu' : 'Import menu');
  let timer;
  let seq = 0;
  textarea.addEventListener('input', () => {
    clearTimeout(timer);
    button.disabled = true;
    timer = setTimeout(async () => {
      const mine = ++seq;
      if (!textarea.value.trim()) {
        preview.textContent = '';
        return;
      }
      try {
        const p = await api('/api/menu/preview', { method: 'POST', body: { menuText: textarea.value } });
        if (mine !== seq) return;
        if (p.errorCount) {
          const e = p.errors[0];
          preview.className = 'hint hint--bad';
          preview.textContent = `${e.line ? `Line ${e.line}: ` : ''}${e.message}`;
        } else {
          preview.className = 'hint hint--ok';
          preview.textContent = `✓ ${p.itemCount} items in ${p.categories.length} categories.${p.warningCount ? ` Note: ${p.warnings[0].message}` : ''}`;
          button.disabled = false;
        }
      } catch {
        button.disabled = false; // Let the server decide.
      }
    }, 300);
  });
  button.addEventListener('click', () => {
    if (replacing && !confirm('Replace this outing’s whole menu with the pasted one?')) return;
    act(async () => {
      const r = await api(`${base}/import`, { method: 'POST', body: { menuText: textarea.value } });
      notice = null;
      return r;
    }, 'Menu imported.');
  });
  return [textarea, preview, button];
}

// --- Item form ------------------------------------------------------------------------

function itemForm(item, categoryId) {
  const field = (label, input) => h('label', { class: 'field' }, h('span', { class: 'small strong' }, label), input);
  const name = h('input', { class: 'input', maxlength: '100', value: item?.name ?? '', required: true });
  const number = h('input', { class: 'input', maxlength: '10', value: item?.itemNumber ?? '', inputmode: 'text' });
  const portion = h('input', { class: 'input', maxlength: '40', value: item?.portion ?? '', placeholder: '2 pieces' });
  const price = h('input', { class: 'input', inputmode: 'decimal', value: money(item?.priceCents), placeholder: 'optional' });
  const desc = h('input', { class: 'input', maxlength: '500', value: item?.description ?? '', placeholder: 'optional' });
  const err = h('p', { class: 'field-error', hidden: true });

  const form = h(
    'form',
    { class: 'item-form stack', novalidate: true },
    field('Name', name),
    h('div', { class: 'row row--nowrap' }, field('#', number), field('Portion', portion), field('Price', price)),
    field('Description', desc),
    err,
    h(
      'div',
      { class: 'row' },
      h('button', { class: 'button button--small', type: 'submit' }, item ? 'Save' : 'Add item'),
      h('button', { class: 'button button--small button--secondary', type: 'button', onclick: () => ((editing = null), draw()) }, 'Cancel'),
      item
        ? h(
            'button',
            {
              class: 'link-button link-button--bad',
              type: 'button',
              onclick: () => {
                if (!confirm(`Delete ${item.name} from this outing’s menu?`)) return;
                editing = null;
                act(() => api(`${base}/items/${item.id}`, { method: 'DELETE' }), `${item.name} deleted.`);
              },
            },
            'Delete',
          )
        : null,
    ),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = toCents(price.value);
    if (cents === undefined) {
      err.textContent = 'Price should look like 8.50.';
      err.hidden = false;
      return;
    }
    const body = { name: name.value, itemNumber: number.value, portion: portion.value, description: desc.value, priceCents: cents };
    editing = null;
    act(
      () =>
        item
          ? api(`${base}/items/${item.id}`, { method: 'PATCH', body })
          : api(`${base}/categories/${categoryId}/items`, { method: 'POST', body }),
      item ? 'Saved.' : `${name.value.trim()} added.`,
    );
  });
  queueMicrotask(() => name.focus());
  return form;
}

// --- Drawing ----------------------------------------------------------------------------

function itemRow(item, i, items) {
  if (editing?.itemId === item.id) return h('li', { class: 'menu-item menu-item--editing' }, itemForm(item));
  const moveBtn = (dir, label, disabled) =>
    h(
      'button',
      {
        class: 'icon-button',
        type: 'button',
        'aria-label': `Move ${item.name} ${dir}`,
        disabled,
        onclick: () => act(() => api(`${base}/items/${item.id}/move`, { method: 'POST', body: { direction: dir } })),
      },
      label,
    );
  return h(
    'li',
    { class: `menu-item${item.isAvailable ? '' : ' menu-item--out'}` },
    item.itemNumber ? h('span', { class: 'menu-item__number' }, item.itemNumber) : null,
    h(
      'button',
      { class: 'menu-item__main menu-item__edit', type: 'button', onclick: () => ((editing = { itemId: item.id }), draw()) },
      h('span', { class: 'menu-item__name' }, item.name),
      h('span', { class: 'menu-item__meta' }, [item.portion, item.priceCents != null ? `$${money(item.priceCents)}` : null].filter(Boolean).join(' · ') || 'Tap to edit'),
    ),
    h(
      'div',
      { class: 'menu-item__tools' },
      h(
        'button',
        {
          class: `toggle${item.isAvailable ? '' : ' toggle--off'}`,
          type: 'button',
          'aria-pressed': String(!item.isAvailable),
          onclick: () =>
            act(
              () => api(`${base}/items/${item.id}`, { method: 'PATCH', body: { isAvailable: !item.isAvailable } }),
              item.isAvailable ? `${item.name} marked sold out.` : `${item.name} is back.`,
            ),
        },
        item.isAvailable ? 'Sold out?' : 'Sold out',
      ),
      moveBtn('up', '↑', i === 0),
      moveBtn('down', '↓', i === items.length - 1),
    ),
  );
}

function categoryCard(cat, i, cats) {
  const catBtn = (label, aria, onclick, disabled = false) =>
    h('button', { class: 'icon-button', type: 'button', 'aria-label': aria, disabled, onclick }, label);
  return h(
    'section',
    { class: 'stack stack--tight' },
    h(
      'div',
      { class: 'row row--between row--nowrap' },
      h('h2', { class: 'menu-section__title' }, cat.name, h('span', { class: 'muted small' }, `  ${cat.items.length}`)),
      h(
        'div',
        { class: 'row row--nowrap' },
        catBtn('✎', `Rename ${cat.name}`, () => {
          const name = prompt('Category name', cat.name);
          if (name != null && name.trim() && name.trim() !== cat.name) {
            act(() => api(`${base}/categories/${cat.id}`, { method: 'PATCH', body: { name } }));
          }
        }),
        catBtn('↑', `Move ${cat.name} up`, () => act(() => api(`${base}/categories/${cat.id}/move`, { method: 'POST', body: { direction: 'up' } })), i === 0),
        catBtn('↓', `Move ${cat.name} down`, () => act(() => api(`${base}/categories/${cat.id}/move`, { method: 'POST', body: { direction: 'down' } })), i === cats.length - 1),
        cat.items.length === 0
          ? catBtn('🗑', `Delete ${cat.name}`, () => act(() => api(`${base}/categories/${cat.id}`, { method: 'DELETE' }), `${cat.name} deleted.`))
          : null,
      ),
    ),
    cat.items.length ? h('ul', { class: 'menu-list' }, cat.items.map(itemRow)) : null,
    editing?.newIn === cat.id
      ? h('div', { class: 'card' }, itemForm(null, cat.id))
      : h('button', { class: 'link-button', type: 'button', onclick: () => ((editing = { newIn: cat.id }), draw()) }, `+ Add item to ${cat.name}`),
  );
}

function draw() {
  const cats = menu.categories;
  const total = cats.reduce((n, c) => n + c.items.length, 0);
  const soldOut = cats.reduce((n, c) => n + c.items.filter((i) => !i.isAvailable).length, 0);
  render(
    main,
    h('p', {}, h('a', { class: 'back', href: `/o/${publicId}/host` }, '← Host dashboard')),
    h('h1', {}, 'Menu'),
    h('p', { class: 'muted' }, `${outing.restaurantName}. Changes apply to this outing only; everyone sees them within a few seconds.`),
    notice ? h('p', { class: `alert ${notice.kind === 'bad' ? 'alert--bad' : 'alert--ok'}`, role: notice.kind === 'bad' ? 'alert' : 'status' }, notice.text) : null,
    cats.length === 0
      ? h('section', { class: 'card stack' }, h('h2', {}, 'Add the menu'), pasteBox({ replacing: false }))
      : [
          h('p', { class: 'small strong' }, `${total} items in ${cats.length} categories${soldOut ? ` · ${soldOut} sold out` : ''}`),
          cats.map(categoryCard),
          h(
            'button',
            {
              class: 'button button--block button--secondary',
              type: 'button',
              onclick: () => {
                const name = prompt('New category name');
                if (name?.trim()) act(() => api(`${base}/categories`, { method: 'POST', body: { name } }), `${name.trim()} added.`);
              },
            },
            'Add a category',
          ),
          h('details', { class: 'card' }, h('summary', { class: 'strong' }, 'Replace the whole menu'), h('div', { class: 'stack', style: 'margin-top:0.75rem' }, h('p', { class: 'muted small' }, 'Only before anyone has ordered.'), pasteBox({ replacing: true }))),
        ],
  );
}

async function start() {
  try {
    const dash = await api(`/api/outings/${encodeURIComponent(publicId)}/host`);
    outing = dash.outing;
    menu = await api(base);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      return pageMessage(main, 'Host only', 'Open your host link on this phone to edit the menu.', { href: '/', label: 'Home' });
    }
    if (err instanceof ApiError && err.status === 404) {
      return pageMessage(main, 'Outing not found', 'This link doesn’t match any outing.', { href: '/', label: 'Home' });
    }
    return pageMessage(main, 'Something went wrong', err.message, { href: location.pathname, label: 'Try again' });
  }
  document.title = `Menu · ${outing.name} · GroupSoosh`;
  draw();
}

start();
