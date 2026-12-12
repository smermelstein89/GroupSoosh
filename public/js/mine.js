// My order: /o/:publicId/mine. What you've submitted (M4), whether your draft
// has unsubmitted changes, and your personal link for getting back in.

import { h, render, api, pathPart, copyField, clock } from './lib.js';
import { loadMembership } from './outing.js';
import { loadDraft, fromOrder, sameOrder, totalQuantity } from './draft.js';

const itemMap = (menu) => new Map(menu.categories.flatMap((c) => c.items.map((i) => [i.id, i])));

/** An order as lines in menu order: "4 × Salmon (1 piece)". */
function orderLines(order, items) {
  const lines = order.items.map(({ itemId, quantity }) => {
    const it = items.get(itemId);
    return h(
      'li',
      { class: 'order-line' },
      h('span', { class: 'order-line__qty' }, `${quantity} ×`),
      h('span', { class: 'order-line__name' }, it ? it.name : 'Item no longer on the menu', it?.portion ? h('span', { class: 'muted' }, ` (${it.portion})`) : null),
    );
  });
  return lines.length ? h('ul', { class: 'order-lines' }, lines) : h('p', {}, 'You submitted an empty order: nothing for you this round.');
}

/** A round before the current one (M6). */
function earlierCard({ round, order }, items) {
  const total = totalQuantity(fromOrder(order));
  return h(
    'details',
    { class: 'card' },
    h('summary', { class: 'strong' }, `Round ${round} · ${total} item${total === 1 ? '' : 's'}`),
    orderLines(order, items),
  );
}

function orderCard(publicId, items, mine, participantId) {
  const { round, order } = mine;
  const submitted = fromOrder(order);
  const draft = round ? loadDraft(publicId, participantId, round.id) : null;
  const unsent = draft && !sameOrder(draft, submitted);
  const editLink = h('a', { class: 'button button--block', href: `/o/${publicId}` }, round?.status === 'open' ? (order ? 'Change my order' : 'Start my order') : 'See the menu');

  const isLocked = round && round.status !== 'open';
  const notice = unsent
    ? h('p', { class: 'alert alert--warn' }, isLocked
        ? 'You had changes you never submitted, so they’re not in the order.'
        : `Your draft has changes you haven’t submitted (${totalQuantity(draft)} items). The host only sees what you submit.`)
    : null;
  const lockedNote = isLocked ? h('p', { class: 'muted small' }, 'Ordering is locked for this round.') : null;

  if (!order) {
    return h('section', { class: 'card stack' }, h('h2', {}, round && round.number > 1 ? `Round ${round.number}` : 'Submitted'), h('p', { class: 'muted' }, 'Nothing submitted yet.'), notice, lockedNote, editLink);
  }
  return h(
    'section',
    { class: 'card stack' },
    h('div', { class: 'row row--between' }, h('h2', {}, round.number > 1 ? `Round ${round.number}` : 'Submitted'), h('span', { class: 'chip' }, `${totalQuantity(submitted)} items`)),
    h('p', { class: 'muted small' }, `Submitted at ${clock(order.submittedAt)}${order.revision > 1 ? ` · changed ${order.revision - 1} time${order.revision > 2 ? 's' : ''}` : ''}`),
    order.editedByHostAt ? h('p', { class: 'alert alert--warn' }, `The host changed your order at ${clock(order.editedByHostAt)}. Submit again if it’s not right.`) : null,
    orderLines(order, items),
    notice,
    lockedNote,
    editLink,
  );
}

const main = document.getElementById('main');
const publicId = pathPart('/o/');

async function start() {
  const data = await loadMembership(main, publicId);
  if (!data) return;
  const { outing, me } = data;
  const [menu, mine] = await Promise.all([
    api(`/api/outings/${encodeURIComponent(publicId)}/menu`),
    api(`/api/outings/${encodeURIComponent(publicId)}/my-order`),
  ]);

  const items = itemMap(menu);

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
    orderCard(outing.publicId, items, mine, me.participantId),
    mine.earlier.map((e) => earlierCard(e, items)),
    h('a', { class: 'button button--block button--secondary', href: `/o/${outing.publicId}/table` }, 'See the table’s order'),
    linkCard,
  );
}

start();
