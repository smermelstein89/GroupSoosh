// My order: /o/:publicId/mine. In M2: your personal link for getting back in.
// Submitted items appear here from M4.

import { h, render, pathPart, copyField } from './lib.js';
import { loadMembership } from './outing.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');

async function start() {
  const data = await loadMembership(main, publicId);
  if (!data) return;
  const { outing, me } = data;

  const linkCard = me.isHost
    ? h(
        'section',
        { class: 'card stack' },
        h('h2', {}, 'Your host link'),
        h('p', {}, 'Open this on any phone to get back in as the host, with your own order. Keep it private.'),
        copyField(me.hostUrl),
      )
    : h(
        'section',
        { class: 'card stack' },
        h('h2', {}, 'Your rejoin link'),
        h(
          'p',
          {},
          'This phone remembers you. To switch phones, or if you clear your browser, open this link to get back in as ',
          h('strong', {}, me.displayName),
          '. Keep it private: anyone with it can order as you.',
        ),
        copyField(me.rejoinUrl),
      );

  render(
    main,
    h('p', {}, h('a', { class: 'back', href: `/o/${outing.publicId}` }, `← ${outing.name}`)),
    h('h1', {}, 'My order'),
    h('section', { class: 'card' }, h('p', { class: 'muted' }, 'Nothing ordered yet. Ordering arrives in the next update.')),
    linkCard,
  );
}

start();
