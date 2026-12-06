// Admin: public tunnel on/off and both app addresses.

import { h, render, api, copyField } from './lib.js';

const stateChip = document.getElementById('tunnel-state');
const explain = document.getElementById('tunnel-explain');
const publicLink = document.getElementById('public-link');
const buttons = document.getElementById('tunnel-buttons');
const errorBox = document.getElementById('tunnel-error');
const homeLink = document.getElementById('home-link');

const LABELS = {
  active: ['On', 'chip'],
  inactive: ['Off', 'chip chip--muted'],
  failed: ['Failed', 'chip chip--bad'],
  activating: ['Starting…', 'chip chip--muted'],
  deactivating: ['Stopping…', 'chip chip--muted'],
};

let busy = false;
let waitingForAddress = false;

function button(label, action, { secondary = false, confirmText } = {}) {
  return h(
    'button',
    {
      class: `button${secondary ? ' button--secondary' : ''}`,
      type: 'button',
      disabled: busy,
      onclick: async () => {
        if (confirmText && !confirm(confirmText)) return;
        await act(action);
      },
    },
    label,
  );
}

function show(status) {
  const [label, cls] = LABELS[status.state] ?? [status.state, 'chip chip--muted'];
  stateChip.textContent = label;
  stateChip.className = cls;

  if (status.baseUrl) {
    explain.textContent = `The app's public address is ${status.baseUrl}; the Quick Tunnel isn't needed.`;
  } else if (status.state === 'active') {
    explain.textContent = status.publicUrl
      ? 'Anyone with the link can reach GroupSoosh from anywhere.'
      : 'Running; waiting for Cloudflare to assign an address…';
  } else {
    explain.textContent = 'GroupSoosh is not reachable from outside your home network.';
  }

  render(publicLink, status.publicUrl ? copyField(status.publicUrl) : null);
  render(homeLink, status.homeUrl ? copyField(status.homeUrl) : h('p', { class: 'muted small' }, 'HOME_URL is not set.'));

  const on = status.state === 'active' || status.state === 'activating';
  render(
    buttons,
    on
      ? [
          button('Stop tunnel', 'stop', {
            confirmText: 'Stop the public tunnel? Anyone using the public link loses access until you start it again.',
          }),
          button('New address', 'restart', {
            secondary: true,
            confirmText: 'Restart the tunnel? It gets a new address and the current public links stop working.',
          }),
        ]
      : [button('Start tunnel', 'start')],
  );
}

async function refresh() {
  try {
    const status = await api('/api/admin/tunnel');
    show(status);
    return status;
  } catch (err) {
    stateChip.textContent = 'Unknown';
    errorBox.textContent = err.message;
    errorBox.hidden = false;
    return null;
  }
}

async function act(action) {
  busy = true;
  errorBox.hidden = true;
  render(buttons, h('p', { class: 'muted' }, action === 'stop' ? 'Stopping…' : 'Starting…'));
  try {
    await api('/api/admin/tunnel', { method: 'POST', body: { action } });
    waitingForAddress = action !== 'stop';
  } catch (err) {
    errorBox.textContent = err.message;
    errorBox.hidden = false;
  } finally {
    busy = false;
  }
  await refresh();
  if (waitingForAddress) pollForAddress();
}

// A new tunnel takes a few seconds to get its trycloudflare address.
async function pollForAddress() {
  for (let i = 0; i < 15 && waitingForAddress; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const status = await refresh();
    if (status?.publicUrl || status?.state === 'failed' || status?.state === 'inactive') break;
  }
  waitingForAddress = false;
}

refresh();
setInterval(() => {
  if (!busy && !waitingForAddress && document.visibilityState === 'visible') refresh();
}, 15_000);
