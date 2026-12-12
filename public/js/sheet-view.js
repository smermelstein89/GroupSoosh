// The combined sheet (M5), shared by the host dashboard and the participants'
// Table page. Two views of the same numbers:
//   Totals     item number, name and total, in the restaurant's order: what the
//              host reads to the server. Tap a row to see who ordered it.
//   By person  the full grid, item column pinned, people scrolling sideways.
// Items nobody ordered are hidden unless "Show everything" is on.

import { h, render, api } from './lib.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Loads the sheet for the host dashboard and the Table page: the current round
 * (following along when a new one starts), or an earlier one picked with the
 * round buttons (M6). load() gives null when nothing changed (a 304).
 */
export function createSheetSource(publicId, { onPick }) {
  let number = null; // null: whatever round is current
  let sheet = null;
  let currentNumber = null;
  const el = h('div', { class: 'tabs', role: 'toolbar', 'aria-label': 'Round', hidden: true });

  function pick(round) {
    number = round === currentNumber ? null : round;
    sheet = null; // a different round: the version alone can't say "unchanged"
    for (const b of el.children) b.setAttribute('aria-pressed', String(Number(b.dataset.round) === round));
    onPick();
  }

  function drawPicker() {
    el.hidden = sheet.rounds.length < 2;
    render(
      el,
      sheet.rounds.map((r) =>
        h('button', { class: 'tab', type: 'button', 'data-round': String(r.number), 'aria-pressed': String(r.id === sheet.round.id), onclick: () => pick(r.number) }, `Round ${r.number}`),
      ),
    );
  }

  return {
    el,
    /** Back to the current round, e.g. after the host starts a new one. */
    followCurrent() {
      number = null;
      sheet = null;
    },
    async load() {
      const asked = number;
      const query = new URLSearchParams();
      if (asked != null) query.set('round', asked);
      if (sheet) query.set('since', sheet.version);
      const next = await api(`/api/outings/${encodeURIComponent(publicId)}/sheet?${query}`);
      // Another round was picked while this was on its way: its own load is coming.
      if (!next || asked !== number) return null;
      sheet = next;
      currentNumber = sheet.currentRound.number;
      drawPicker();
      return sheet;
    },
  };
}

export function createSheetView({ emptyText = 'Nothing submitted yet. Orders show up here once people tap Submit.' } = {}) {
  const ui = { mode: 'totals', showAll: false, open: new Set() };
  let data = null;

  const summaryEl = h('p', { class: 'sheet__summary', 'aria-live': 'polite' });
  const bodyEl = h('div', { class: 'sheet__body' });

  const modeButton = (mode, label) =>
    h('button', {
      class: 'segmented__item',
      type: 'button',
      role: 'tab',
      'data-mode': mode,
      onclick: () => {
        ui.mode = mode;
        draw();
      },
    }, label);
  const modes = h('div', { class: 'segmented', role: 'tablist', 'aria-label': 'Sheet view' }, modeButton('totals', 'Totals'), modeButton('people', 'By person'));

  const showAllBox = h('input', {
    type: 'checkbox',
    onchange: () => {
      ui.showAll = showAllBox.checked;
      draw();
    },
  });
  const controls = h(
    'div',
    { class: 'sheet__controls' },
    modes,
    h('label', { class: 'check' }, showAllBox, ' Show items nobody ordered'),
  );

  const el = h('section', { class: 'sheet stack' }, controls, summaryEl, bodyEl);

  const names = () => new Map(data.people.map((p) => [p.id, p.id === data.meId ? `${p.displayName} (you)` : p.displayName]));
  const visibleItems = () => (ui.showAll ? data.items : data.items.filter((i) => i.total > 0));

  function itemLabel(item) {
    return [
      item.itemNumber ? h('span', { class: 'sheet__num' }, item.itemNumber) : null,
      h(
        'span',
        { class: 'sheet__name' },
        h('span', { class: item.isAvailable ? '' : 'sheet__out' }, item.name),
        item.portion ? h('span', { class: 'sheet__portion' }, ` ${item.portion}`) : null,
        item.isAvailable ? null : h('span', { class: 'chip chip--muted' }, 'Sold out'),
      ),
    ];
  }

  // --- Totals ------------------------------------------------------------------------

  function totalsRow(item, who) {
    const isOpen = ui.open.has(item.id);
    const orderers = data.people.filter((p) => item.by[p.id]);
    const row = h(
      'li',
      { class: `sheet-row${item.total ? '' : ' sheet-row--zero'}` },
      h(
        'button',
        {
          class: 'sheet-row__main',
          type: 'button',
          'aria-expanded': item.total ? String(isOpen) : null,
          disabled: !item.total,
          onclick: () => {
            if (isOpen) ui.open.delete(item.id);
            else ui.open.add(item.id);
            draw();
          },
        },
        itemLabel(item),
        h('span', { class: 'sheet__total' }, String(item.total)),
      ),
      isOpen && orderers.length
        ? h(
            'p',
            { class: 'sheet-row__who' },
            orderers.map((p, i) => [i ? ' · ' : '', h('span', { class: `sheet-row__person${p.id === data.meId ? ' strong' : ''}` }, `${who.get(p.id)} ${item.by[p.id]}`)]),
          )
        : null,
    );
    return row;
  }

  function drawTotals() {
    const who = names();
    const sections = [];
    let current = null;
    for (const item of visibleItems()) {
      if (!current || current.id !== item.categoryId) {
        current = { id: item.categoryId, name: item.category, rows: [] };
        sections.push(current);
      }
      current.rows.push(totalsRow(item, who));
    }
    render(
      bodyEl,
      sections.map((s) =>
        h('section', { class: 'sheet-section' }, h('h3', { class: 'sheet-section__title' }, s.name), h('ul', { class: 'sheet-list' }, s.rows)),
      ),
    );
  }

  // --- By person -------------------------------------------------------------------------

  function drawPeople() {
    const people = data.people;
    const mine = (p) => (p.id === data.meId ? ' sheet-grid__me' : '');
    const head = h(
      'tr',
      {},
      h('th', { class: 'sheet-grid__item', scope: 'col' }, 'Item'),
      h('th', { class: 'sheet-grid__total', scope: 'col' }, 'Total'),
      people.map((p) => h('th', { class: `sheet-grid__person${mine(p)}`, scope: 'col', title: p.displayName }, p.id === data.meId ? 'You' : p.displayName)),
    );
    // Category rows, as in Totals: the same name can be in two sections (Tuna sashimi, Tuna sushi).
    const rows = [];
    let categoryId = null;
    for (const item of visibleItems()) {
      if (item.categoryId !== categoryId) {
        categoryId = item.categoryId;
        rows.push(
          h(
            'tr',
            { class: 'sheet-grid__cat' },
            h('th', { class: 'sheet-grid__item', scope: 'rowgroup' }, item.category),
            h('td', { colspan: String(people.length + 1) }),
          ),
        );
      }
      rows.push(
        h(
          'tr',
          { class: item.total ? '' : 'sheet-row--zero' },
          h('th', { class: 'sheet-grid__item', scope: 'row' }, itemLabel(item)),
          h('td', { class: 'sheet-grid__total' }, String(item.total)),
          people.map((p) => h('td', { class: `sheet-grid__cell${mine(p)}` }, item.by[p.id] ? String(item.by[p.id]) : '')),
        ),
      );
    }
    const foot = h(
      'tr',
      {},
      h('th', { class: 'sheet-grid__item', scope: 'row' }, 'Total'),
      h('td', { class: 'sheet-grid__total' }, String(data.summary.quantity)),
      people.map((p) => h('td', { class: `sheet-grid__cell${mine(p)}` }, p.status === 'submitted' ? String(p.quantity) : '–')),
    );
    // Keep the sideways scroll position when a poll brings new numbers.
    const scrollLeft = bodyEl.querySelector('.sheet-grid-wrap')?.scrollLeft ?? 0;
    const wrap = h(
      'div',
      { class: 'sheet-grid-wrap', tabindex: '0', role: 'region', 'aria-label': 'Orders by person' },
      h('table', { class: 'sheet-grid' }, h('thead', {}, head), h('tbody', {}, rows), h('tfoot', {}, foot)),
    );
    render(
      bodyEl,
      wrap,
      people.some((p) => p.status !== 'submitted') ? h('p', { class: 'muted small' }, '– means nothing submitted.') : null,
    );
    wrap.scrollLeft = scrollLeft;
  }

  // --- Whole view ---------------------------------------------------------------------------

  function draw() {
    if (!data) return;
    for (const b of modes.children) b.setAttribute('aria-selected', String(b.dataset.mode === ui.mode));
    const { quantity, orderedItems } = data.summary;
    summaryEl.textContent = quantity
      ? `${plural(quantity, 'order')} of ${plural(orderedItems, 'item')}${data.rounds.length > 1 ? ` · round ${data.round.number}` : ''}`
      : '';
    if (!quantity && !ui.showAll) {
      render(bodyEl, h('p', { class: 'muted' }, data.round.status === 'open' ? emptyText : 'Nobody ordered anything in this round.'));
      return;
    }
    if (ui.mode === 'totals') drawTotals();
    else drawPeople();
  }

  return {
    el,
    update(sheet) {
      data = sheet;
      // Rows that no longer have orders can't stay open.
      for (const id of ui.open) if (!sheet.items.some((i) => i.id === id && i.total > 0)) ui.open.delete(id);
      draw();
    },
  };
}
