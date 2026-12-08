// Host dashboard: /o/:publicId/host. Who has joined and submitted, sharing, and new rejoin links.
// Totals, By person and version-based polling arrive in M5.

import { h, render, api, ApiError, pathPart, copyField, pageMessage, timeAgo, rememberOuting } from './lib.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');
const REFRESH_MS = 10_000;

// Rejoin links the host just made, kept on screen across refreshes: participant id -> url.
const issuedLinks = new Map();
let shell;

async function rejoinLink(participant) {
  const ok = confirm(
    `Make a new rejoin link for ${participant.displayName}? Their current link and phone stop working until they open the new one.`,
  );
  if (!ok) return;
  try {
    const res = await api(
      `/api/outings/${encodeURIComponent(publicId)}/host/participants/${participant.id}/rejoin-link`,
      { method: 'POST' },
    );
    issuedLinks.set(participant.id, res.rejoinUrl);
    refresh();
  } catch (err) {
    alert(err.message);
  }
}

function participantRow(p) {
  const issued = issuedLinks.get(p.id);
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
        h('span', { class: 'muted small' }, ` · joined ${timeAgo(p.joinedAt)}`),
      ),
      p.status === 'submitted'
        ? h('span', { class: 'chip', title: `Submitted ${timeAgo(p.submittedAt)}` }, `✓ ${p.quantity} item${p.quantity === 1 ? '' : 's'}`)
        : h('span', { class: 'chip chip--muted' }, 'Joined'),
    ),
    p.isHost
      ? null
      : issued
        ? h('div', { class: 'stack' }, h('p', { class: 'small' }, `Send this to ${p.displayName}:`), copyField(issued))
        : h(
            'button',
            { class: 'link-button small', type: 'button', onclick: () => rejoinLink(p) },
            'New rejoin link',
          ),
  );
}

async function refresh() {
  let dash;
  try {
    dash = await api(`/api/outings/${encodeURIComponent(publicId)}/host`);
  } catch (err) {
    if (shell) return; // Keep showing the last good view; the next refresh may work.
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      return pageMessage(main, 'Host only', 'Open your host link on this phone to manage this outing.', {
        href: '/',
        label: 'Home',
      });
    }
    if (err instanceof ApiError && err.status === 404) {
      return pageMessage(main, 'Outing not found', 'This link doesn’t match any outing.', { href: '/', label: 'Home' });
    }
    return pageMessage(main, 'Something went wrong', err.message, { href: location.pathname, label: 'Try again' });
  }

  const { outing, participants } = dash;
  if (!shell) {
    document.title = `Host · ${outing.name} · GroupSoosh`;
    rememberOuting({ publicId: outing.publicId, name: outing.name, restaurantName: outing.restaurantName, role: 'host' });
    shell = { list: h('ul', { class: 'list' }), count: h('p', { class: 'muted' }) };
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
      h('section', { class: 'stack' }, h('h2', {}, 'People'), shell.count, shell.list),
    );
  }
  const guests = participants.length - 1;
  shell.count.textContent =
    guests === 0
      ? 'Only you so far. Share the room code to invite the table.'
      : `${participants.length} people at the table · ${participants.filter((p) => p.status === 'submitted').length} of ${participants.length} submitted.`;
  render(shell.list, participants.map(participantRow));
}

refresh();
setInterval(() => {
  if (document.visibilityState === 'visible') refresh();
}, REFRESH_MS);
