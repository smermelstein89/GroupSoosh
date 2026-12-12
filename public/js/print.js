// Print sheet: /o/:publicId/host/print?round=<number> (M6). The By person grid on
// paper: item, total, then a column per person. Ordered items only. A snapshot,
// not live: what you see is what prints. The @media print rules are in app.css.

import { h, render, api, pathPart, pageMessage, clock } from './lib.js';
import { loadMembership } from './outing.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');
const params = new URLSearchParams(location.search);

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

function grid(sheet, withPeople) {
  // Only people who ordered something: an empty column wastes paper.
  const people = withPeople ? sheet.people.filter((p) => p.quantity > 0) : [];
  // Many menus have no item numbers: skip that column.
  const numbered = sheet.items.some((i) => i.total && i.itemNumber);
  const rows = [];
  let categoryId = null;
  for (const item of sheet.items) {
    if (!item.total) continue;
    if (item.categoryId !== categoryId) {
      categoryId = item.categoryId;
      rows.push(h('tr', { class: 'print-grid__cat' }, h('th', { colspan: String((numbered ? 3 : 2) + people.length), scope: 'rowgroup' }, item.category)));
    }
    rows.push(
      h(
        'tr',
        {},
        numbered ? h('td', { class: 'print-grid__num' }, item.itemNumber ?? '') : null,
        h('th', { class: 'print-grid__item', scope: 'row' }, item.name, item.portion ? h('span', { class: 'print-grid__portion' }, ` ${item.portion}`) : null),
        h('td', { class: 'print-grid__total' }, String(item.total)),
        people.map((p) => h('td', {}, item.by[p.id] ? String(item.by[p.id]) : '')),
      ),
    );
  }
  return h(
    'table',
    { class: 'print-grid' },
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        numbered ? h('th', { class: 'print-grid__num', scope: 'col' }, '#') : null,
        h('th', { class: 'print-grid__item', scope: 'col' }, 'Item'),
        h('th', { class: 'print-grid__total', scope: 'col' }, 'Total'),
        people.map((p) => h('th', { class: 'print-grid__person', scope: 'col' }, p.displayName)),
      ),
    ),
    h('tbody', {}, rows),
    h(
      'tfoot',
      {},
      h(
        'tr',
        {},
        numbered ? h('td') : null,
        h('th', { class: 'print-grid__item', scope: 'row' }, 'Total'),
        h('td', { class: 'print-grid__total' }, String(sheet.summary.quantity)),
        people.map((p) => h('td', {}, String(p.quantity))),
      ),
    ),
  );
}

async function start() {
  const data = await loadMembership(main, publicId);
  if (!data) return;
  const { outing, me } = data;
  const back = `/o/${outing.publicId}/host`;
  if (!me.isHost) return pageMessage(main, 'Host only', 'Only the host can print the sheet.', { href: `/o/${outing.publicId}/table`, label: 'See the table’s order' });

  let sheet;
  try {
    const round = params.get('round');
    sheet = await api(`/api/outings/${encodeURIComponent(publicId)}/sheet${round ? `?round=${encodeURIComponent(round)}` : ''}`);
  } catch (err) {
    return pageMessage(main, 'Can’t open this sheet', err.message, { href: back, label: 'Host dashboard' });
  }
  const { round, summary } = sheet;
  // The browser suggests this as the PDF's file name.
  document.title = `${outing.name} · Round ${round.number}`;

  const area = h('div', { class: 'print-area' });
  const names = h('input', { type: 'checkbox', checked: true, onchange: () => draw() });
  const draw = () => render(area, grid(sheet, names.checked));
  if (summary.quantity) draw();
  else render(area, h('p', { class: 'muted' }, 'Nothing ordered in this round.'));

  render(
    main,
    h(
      'div',
      { class: 'stack no-print' },
      h('p', {}, h('a', { class: 'back', href: back }, '← Host dashboard')),
      round.status === 'open'
        ? h('p', { class: 'alert alert--warn' }, `Round ${round.number} is still open, so orders can change after you print. Lock it first for a final sheet.`)
        : null,
      h('div', { class: 'row' }, h('button', { class: 'button', type: 'button', disabled: !summary.quantity, onclick: () => window.print() }, 'Print')),
      h('label', { class: 'check' }, names, ' Show who ordered what'),
    ),
    h('h1', {}, `${outing.name} · Round ${round.number}`),
    h(
      'p',
      { class: 'muted' },
      [
        outing.restaurantName,
        new Date(round.lockedAt ?? Date.now()).toLocaleDateString([], { dateStyle: 'medium' }),
        round.lockedAt ? `locked ${clock(round.lockedAt)}` : `not final, as of ${clock(new Date().toISOString())}`,
        `${plural(summary.quantity, 'order')} of ${plural(summary.orderedItems, 'item')}`,
      ].join(' · '),
    ),
    area,
  );
}

start();
