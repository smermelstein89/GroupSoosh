// Order: /o/:publicId. In M2 it confirms you're in; the menu and +/− arrive in M3 and M4.

import { h, render, pathPart } from './lib.js';
import { loadMembership } from './outing.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');

async function start() {
  const data = await loadMembership(main, publicId);
  if (!data) return;
  const { outing, me } = data;

  render(
    main,
    h('p', { class: 'eyebrow' }, `Room ${outing.roomCode}`),
    h('h1', {}, outing.name),
    h('p', { class: 'muted' }, outing.restaurantName),
    h(
      'section',
      { class: 'card stack' },
      h('p', { class: 'status status--ok' }, `You’re in, ${me.displayName}.`),
      h('p', {}, 'The menu and ordering arrive in the next update. Keep this page handy.'),
    ),
    h(
      'nav',
      { class: 'stack' },
      h('a', { class: 'button button--block button--secondary', href: `/o/${outing.publicId}/mine` }, 'My order and rejoin link'),
      me.isHost
        ? h('a', { class: 'button button--block button--secondary', href: `/o/${outing.publicId}/host` }, 'Host dashboard')
        : null,
    ),
  );
}

start();
