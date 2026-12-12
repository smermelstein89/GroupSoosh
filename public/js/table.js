// Table: /o/:publicId/table (M5). The combined order for everyone at the table,
// read-only: submitted orders only, never drafts. Polls every 15 s with
// ?since=<version>, so an idle poll is a 304 with no body.

import { h, render } from './lib.js';
import { loadMembership } from './outing.js';
import { createSheetView, createSheetSource } from './sheet-view.js';

const main = document.getElementById('main');
const publicId = location.pathname.split('/')[2] ?? '';
const POLL_MS = 15_000;

let source;
let view;
let status;
let offline;

async function poll() {
  try {
    const sheet = await source.load();
    offline.hidden = true;
    if (!sheet) return;
    view.update(sheet);
    const { submitted, people } = sheet.summary;
    status.textContent = `${submitted} of ${people} submitted${sheet.round.status === 'locked' ? ' · locked' : ''}`;
  } catch {
    offline.hidden = false;
  }
}

async function start() {
  const data = await loadMembership(main, decodeURIComponent(publicId));
  if (!data) return;
  const { outing, me } = data;
  document.title = `Table · ${outing.name} · GroupSoosh`;
  view = createSheetView();
  source = createSheetSource(outing.publicId, { onPick: poll });
  status = h('p', { class: 'status', 'aria-live': 'polite' });
  offline = h('p', { class: 'alert alert--warn', hidden: true }, 'Can’t reach the server. Showing the last numbers; retrying…');
  render(
    main,
    h('p', {}, h('a', { class: 'back', href: `/o/${outing.publicId}` }, `← ${outing.name}`)),
    h('h1', {}, 'The table’s order'),
    h('p', { class: 'muted' }, 'What everyone has submitted so far. Drafts stay private until Submit.'),
    offline,
    source.el,
    status,
    view.el,
    me.isHost ? h('a', { class: 'button button--block button--secondary', href: `/o/${outing.publicId}/host` }, 'Host dashboard') : null,
  );
  await poll();
  setInterval(() => {
    if (document.visibilityState === 'visible') poll();
  }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') poll();
  });
}

start();
