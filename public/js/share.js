// Share: /o/:publicId/host/share. Room code, invite link, QR, and the host-link warning.

import { h, render, api, ApiError, pathPart, copyField, pageMessage, rememberOuting } from './lib.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');

async function start() {
  let share;
  let dash;
  try {
    [share, dash] = await Promise.all([
      api(`/api/outings/${encodeURIComponent(publicId)}/host/share`),
      api(`/api/outings/${encodeURIComponent(publicId)}/host`),
    ]);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      return pageMessage(main, 'Host only', 'Open your host link on this phone to share this outing.', {
        href: '/',
        label: 'Home',
      });
    }
    if (err instanceof ApiError && err.status === 404) {
      return pageMessage(main, 'Outing not found', 'This link doesn’t match any outing.', { href: '/', label: 'Home' });
    }
    return pageMessage(main, 'Something went wrong', err.message, { href: location.pathname, label: 'Try again' });
  }

  const { outing } = dash;
  document.title = `Share ${outing.name} · GroupSoosh`;
  rememberOuting({
    publicId: outing.publicId,
    name: outing.name,
    restaurantName: outing.restaurantName,
    role: 'host',
    hostUrl: share.hostUrl,
  });

  const qr = h('img', {
    class: 'qr',
    src: `/api/outings/${encodeURIComponent(publicId)}/host/qr.svg`,
    alt: `QR code that opens ${share.inviteUrl}`,
    width: '240',
    height: '240',
  });

  // Full screen: tap the QR (or the button) so the table can scan it easily.
  const overlay = h(
    'div',
    { class: 'qr-overlay', hidden: true, role: 'dialog', 'aria-label': 'QR code, full screen' },
    h('img', { class: 'qr qr--large', src: qr.src, alt: qr.alt }),
    h('p', { class: 'qr-overlay__code' }, share.roomCode),
    h('p', { class: 'muted' }, 'Tap anywhere to close'),
  );
  const openOverlay = () => (overlay.hidden = false);
  overlay.addEventListener('click', () => (overlay.hidden = true));
  qr.addEventListener('click', openOverlay);

  const shareButton =
    navigator.share &&
    h(
      'button',
      {
        class: 'button button--block button--secondary',
        type: 'button',
        onclick: () =>
          navigator
            .share({ title: outing.name, text: `Join ${outing.name} on GroupSoosh`, url: share.inviteUrl })
            .catch(() => {}),
      },
      'Send invite…',
    );

  render(
    main,
    h('p', {}, h('a', { class: 'back', href: `/o/${outing.publicId}/host` }, '← Host dashboard')),
    h('h1', {}, outing.name),
    h('p', { class: 'muted' }, outing.restaurantName),

    h(
      'section',
      { class: 'card stack center' },
      h('p', { class: 'eyebrow' }, 'Room code'),
      h('p', { class: 'room-code', 'aria-label': `Room code ${[...share.roomCode].join(' ')}` }, share.roomCode),
      qr,
      h('button', { class: 'button button--block', type: 'button', onclick: openOverlay }, 'Show QR full screen'),
      shareButton,
    ),

    h('section', { class: 'card stack' }, h('h2', {}, 'Invite link'), copyField(share.inviteUrl)),

    h(
      'section',
      { class: 'card stack card--warn' },
      h('h2', {}, 'Bookmark your host link'),
      h(
        'p',
        {},
        'It’s the only way back into the host dashboard on another phone or after clearing your browser. Keep it private.',
      ),
      copyField(share.hostUrl),
    ),
    overlay,
  );
}

start();
