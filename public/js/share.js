// Share: /o/:publicId/host/share. Room code, QR, invite links (public and home),
// and the host-link warning.

import { h, render, api, ApiError, pathPart, copyField, pageMessage, rememberOuting } from './lib.js';

const main = document.getElementById('main');
const publicId = pathPart('/o/');

const KIND = {
  public: { tab: 'Anywhere', label: 'Anywhere (public link)', hint: 'Works on any phone, on Wi-Fi or cellular.' },
  home: { tab: 'Home Wi-Fi', label: 'Home Wi-Fi only', hint: 'Only works on your home network.' },
  current: { tab: 'Invite', label: 'Invite link', hint: '' },
};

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
  const { links } = share;
  document.title = `Share ${outing.name} · GroupSoosh`;
  // Remember the host link that works from the most places.
  rememberOuting({
    publicId: outing.publicId,
    name: outing.name,
    restaurantName: outing.restaurantName,
    role: 'host',
    hostUrl: links[0].hostUrl,
  });

  // --- QR for the selected link ---------------------------------------------
  const qrSrc = (kind) => `/api/outings/${encodeURIComponent(publicId)}/host/qr.svg?for=${kind}`;
  let selected = links[0];
  const qr = h('img', { class: 'qr', width: '240', height: '240' });
  const qrBig = h('img', { class: 'qr qr--large' });
  const qrHint = h('p', { class: 'muted small' });
  const tabs = h('div', { class: 'segmented', role: 'tablist', 'aria-label': 'Which link the QR opens' });

  function select(link) {
    selected = link;
    qr.src = qrBig.src = qrSrc(link.kind);
    qr.alt = qrBig.alt = `QR code that opens ${link.inviteUrl}`;
    qrHint.textContent = KIND[link.kind].hint;
    for (const b of tabs.children) b.setAttribute('aria-selected', String(b.dataset.kind === link.kind));
  }
  if (links.length > 1) {
    for (const link of links) {
      tabs.append(
        h(
          'button',
          { class: 'segmented__item', type: 'button', role: 'tab', 'data-kind': link.kind, onclick: () => select(link) },
          KIND[link.kind].tab,
        ),
      );
    }
  }
  select(selected);

  const overlay = h(
    'div',
    { class: 'qr-overlay', hidden: true, role: 'dialog', 'aria-label': 'QR code, full screen' },
    qrBig,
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
            .share({ title: outing.name, text: `Join ${outing.name} on GroupSoosh`, url: selected.inviteUrl })
            .catch(() => {}),
      },
      'Send invite…',
    );

  // --- Tunnel off: say why there's no public link -------------------------------
  const starting = share.tunnel.state === 'active' || share.tunnel.state === 'activating';
  const tunnelOff =
    share.tunnel.usesTunnel && !links.some((l) => l.kind === 'public')
      ? h(
          'p',
          { class: 'alert alert--warn' },
          starting
            ? 'The public link is starting up. Reload this page in a minute to get it; until then only people on your home Wi-Fi can join.'
            : 'The public link is off, so only people on your home Wi-Fi can join. Turn it on from the Admin page on your home network.',
        )
      : null;

  const labelled = (link, url) =>
    h('div', { class: 'stack stack--tight' }, h('p', { class: 'small strong' }, KIND[link.kind].label), copyField(url));

  render(
    main,
    h('p', {}, h('a', { class: 'back', href: `/o/${outing.publicId}/host` }, '← Host dashboard')),
    h('h1', {}, outing.name),
    h('p', { class: 'muted' }, outing.restaurantName),
    tunnelOff,

    h(
      'section',
      { class: 'card stack center' },
      h('p', { class: 'eyebrow' }, 'Room code'),
      h('p', { class: 'room-code', 'aria-label': `Room code ${[...share.roomCode].join(' ')}` }, share.roomCode),
      links.length > 1 ? tabs : null,
      qr,
      qrHint,
      h('button', { class: 'button button--block', type: 'button', onclick: openOverlay }, 'Show QR full screen'),
      shareButton,
    ),

    h(
      'section',
      { class: 'card stack' },
      h('h2', {}, links.length > 1 ? 'Invite links' : 'Invite link'),
      links.map((l) => labelled(l, l.inviteUrl)),
    ),

    h(
      'section',
      { class: 'card stack card--warn' },
      h('h2', {}, 'Bookmark your host link'),
      h(
        'p',
        {},
        'It’s the only way back into the host dashboard on another phone or after clearing your browser. Keep it private.',
      ),
      links.map((l) => labelled(l, l.hostUrl)),
      links.some((l) => l.kind === 'public')
        ? h('p', { class: 'hint' }, 'The public address changes whenever the tunnel restarts; the home link doesn’t.')
        : null,
    ),
    overlay,
  );
}

start();
