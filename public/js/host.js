// Host dashboard: /o/:publicId/host.
//   M2: who has joined, sharing, new rejoin links.
//   M5: the combined sheet (Totals / By person, hide zeros), polling every 4 s
//       with ?since=<version> (304 when nothing changed), adding someone
//       without a phone, and changing anyone's order.
//   M6: lock and unlock the round, start the next one, look back, print.

import { h, render, api, ApiError, pathPart, copyField, pageMessage, timeAgo, rememberOuting, errorBox, clock } from './lib.js';
import { createSheetView, createSheetSource } from './sheet-view.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');
const base = `/api/outings/${encodeURIComponent(publicId)}`;
const POLL_MS = 4_000; // plan, section 2: the host dashboard polls every 4 s

// Rejoin links the host just made, kept on screen across refreshes: participant id -> url.
const issuedLinks = new Map();
let sheet = null; // the last sheet the server sent
let source = null;
let ui = null;
let changingRound = false;

async function rejoinLink(person) {
  const ok = person.addedByHost
    ? confirm(`Make a link so ${person.displayName} can order on their own phone?`)
    : confirm(`Make a new rejoin link for ${person.displayName}? Their current link and phone stop working until they open the new one.`);
  if (!ok) return;
  try {
    const res = await api(`${base}/host/participants/${person.id}/rejoin-link`, { method: 'POST' });
    issuedLinks.set(person.id, res.rejoinUrl);
    drawPeople();
  } catch (err) {
    alert(err.message);
  }
}

const orderHref = (p) => (p.id === sheet.meId ? `/o/${publicId}` : `/o/${publicId}/host/order/${p.id}`);

// --- The round: lock, unlock, next (M6) ----------------------------------------------

const viewingCurrent = () => sheet.round.id === sheet.currentRound.id;

async function changeRound(action, question) {
  if (changingRound || (question && !confirm(question))) return;
  changingRound = true;
  drawRound();
  try {
    await api(`${base}/host/round/${action}`, { method: 'POST', body: { roundId: sheet.currentRound.id } });
  } catch (err) {
    alert(err.message);
  }
  changingRound = false;
  source.followCurrent();
  await poll();
  drawRound();
}

function lockQuestion() {
  const { number } = sheet.currentRound;
  const waiting = viewingCurrent() ? sheet.people.filter((p) => p.status !== 'submitted').map((p) => p.displayName) : [];
  return [
    `Lock round ${number}? Nobody can change their order until you unlock it.`,
    waiting.length ? `Not submitted yet: ${waiting.join(', ')}.` : null,
  ].filter(Boolean).join('\n\n');
}

function drawRound() {
  if (!sheet) return;
  const { number, status, lockedAt } = sheet.currentRound;
  const button = (label, onclick, kind = '') => h('button', { class: `button ${kind}`, type: 'button', disabled: changingRound, onclick }, label);
  render(
    ui.round,
    status === 'open'
      ? [
          h('h2', {}, `Round ${number} is open`),
          h('p', { class: 'muted' }, 'Lock it when you’re ready to order, so the sheet can’t change while you read it out.'),
          button(`Lock round ${number}`, () => changeRound('lock', lockQuestion())),
        ]
      : [
          h('h2', {}, `Round ${number} is locked`),
          h('p', { class: 'muted' }, `Locked at ${clock(lockedAt)}. The sheet is final unless you unlock it.`),
          h(
            'div',
            { class: 'row' },
            button(`Start round ${number + 1}`, () => changeRound('next', `Start round ${number + 1}? Everyone starts with an empty order, and round ${number} can’t be unlocked after that.`)),
            button('Unlock', () => changeRound('unlock'), 'button--secondary'),
          ),
        ],
  );
  ui.round.classList.toggle('card--warn', status === 'locked');
  ui.print.href = `/o/${publicId}/host/print?round=${sheet.round.number}`;
}

function statusChip(p) {
  if (p.status !== 'submitted') return h('span', { class: 'chip chip--muted' }, p.addedByHost ? 'No order yet' : 'Joined');
  return h('span', { class: 'chip', title: `Submitted ${timeAgo(p.submittedAt)}` }, `✓ ${p.quantity} item${p.quantity === 1 ? '' : 's'}`);
}

function personRow(p) {
  const issued = issuedLinks.get(p.id);
  const detail = [
    p.addedByHost ? 'no phone, you order for them' : `joined ${timeAgo(p.joinedAt)}`,
    p.status === 'submitted' ? `submitted ${timeAgo(p.submittedAt)}` : null,
    p.editedByHostAt && p.id !== sheet.meId && !p.addedByHost ? 'changed by you' : null,
  ].filter(Boolean);
  const canEdit = viewingCurrent() && sheet.round.status === 'open';
  return h(
    'li',
    { class: 'list__item list__item--stack' },
    h(
      'div',
      { class: 'row row--between' },
      h(
        'div',
        {},
        h('span', { class: 'list__title' }, p.displayName),
        p.isHost ? h('span', { class: 'chip' }, 'Host') : null,
        h('p', { class: 'muted small' }, detail.join(' · ')),
      ),
      statusChip(p),
    ),
    h(
      'div',
      { class: 'row' },
      canEdit
        ? h('a', { class: 'link-button small', href: orderHref(p) }, p.id === sheet.meId ? 'My order' : p.status === 'submitted' ? 'Change order' : 'Order for them')
        : null,
      p.isHost || issued
        ? null
        : h('button', { class: 'link-button small', type: 'button', onclick: () => rejoinLink(p) }, p.addedByHost ? 'Give them a link' : 'New rejoin link'),
    ),
    issued ? h('div', { class: 'stack' }, h('p', { class: 'small' }, `Send this to ${p.displayName}:`), copyField(issued)) : null,
  );
}

function drawPeople() {
  if (!sheet) return;
  const { people, summary } = sheet;
  ui.count.textContent =
    people.length === 1
      ? 'Only you so far. Share the room code to invite the table.'
      : `${summary.submitted} of ${people.length} submitted${sheet.rounds.length > 1 ? ` in round ${sheet.round.number}` : ''}`;
  ui.count.className = `status${summary.submitted === people.length ? ' status--ok' : ''}`;
  render(ui.people, people.map(personRow));
}

function addPersonForm() {
  const input = h('input', { class: 'input', name: 'displayName', maxlength: '30', autocomplete: 'off', placeholder: 'Their name', 'aria-label': 'Name of someone without a phone' });
  const error = h('div');
  const button = h('button', { class: 'button button--small', type: 'submit' }, 'Add');
  return h(
    'details',
    { class: 'card' },
    h('summary', { class: 'strong' }, 'Add someone without a phone'),
    h(
      'form',
      {
        class: 'stack',
        onsubmit: async (e) => {
          e.preventDefault();
          button.disabled = true;
          render(error);
          try {
            const res = await api(`${base}/host/participants`, { method: 'POST', body: { displayName: input.value } });
            if (sheet?.currentRound.status === 'open') {
              location.href = `/o/${publicId}/host/order/${res.id}`;
              return;
            }
            // Locked: they're on the list, and can order next round.
            input.value = '';
            button.disabled = false;
            await poll();
          } catch (err) {
            render(error, errorBox(err.message));
            button.disabled = false;
          }
        },
      },
      h('p', { class: 'muted small' }, 'They get their own row on the sheet, and you fill in their order.'),
      h('div', { class: 'row row--nowrap' }, input, button),
      error,
    ),
  );
}

function buildShell(outing) {
  document.title = `Host · ${outing.name} · GroupSoosh`;
  rememberOuting({ publicId: outing.publicId, name: outing.name, restaurantName: outing.restaurantName, role: 'host' });
  source = createSheetSource(outing.publicId, { onPick: poll });
  ui = {
    round: h('section', { class: 'card stack' }),
    print: h('a', { class: 'button button--small button--secondary' }, 'Print'),
    count: h('p', { class: 'status', 'aria-live': 'polite' }),
    people: h('ul', { class: 'list' }),
    sheet: createSheetView(),
    offline: h('p', { class: 'alert alert--warn', hidden: true }, 'Can’t reach the server. Showing the last numbers; retrying…'),
  };
  render(
    main,
    h('p', {}, h('a', { class: 'back', href: '/' }, '← GroupSoosh')),
    h('p', { class: 'eyebrow' }, `Room ${outing.roomCode}`),
    h('h1', {}, outing.name),
    h('p', { class: 'muted' }, outing.restaurantName),
    h(
      'nav',
      { class: 'row' },
      h('a', { class: 'button', href: `/o/${outing.publicId}/host/share` }, 'Share / QR'),
      h('a', { class: 'button button--secondary', href: `/o/${outing.publicId}/host/menu` }, 'Edit menu'),
      h('a', { class: 'button button--secondary', href: `/o/${outing.publicId}` }, 'My order'),
    ),
    ui.offline,
    ui.count,
    ui.round,
    h('section', { class: 'stack' }, h('div', { class: 'row row--between' }, h('h2', {}, 'Order sheet'), ui.print), source.el, ui.sheet.el),
    h('section', { class: 'stack' }, h('h2', {}, 'People'), ui.people, addPersonForm()),
  );
}

async function poll() {
  try {
    const next = await source.load();
    ui.offline.hidden = true;
    if (next) {
      sheet = next;
      ui.sheet.update(sheet);
      drawRound();
    }
  } catch {
    ui.offline.hidden = false;
  }
  drawPeople(); // also keeps "joined 3 min ago" current
}

async function start() {
  let dash;
  try {
    dash = await api(`${base}/host`);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      return pageMessage(main, 'Host only', 'Open your host link on this phone to manage this outing.', { href: '/', label: 'Home' });
    }
    if (err instanceof ApiError && err.status === 404) {
      return pageMessage(main, 'Outing not found', 'This link doesn’t match any outing.', { href: '/', label: 'Home' });
    }
    return pageMessage(main, 'Something went wrong', err.message, { href: location.pathname, label: 'Try again' });
  }
  buildShell(dash.outing);
  await poll();
  setInterval(() => {
    if (document.visibilityState === 'visible') poll();
  }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') poll();
  });
}

start();
