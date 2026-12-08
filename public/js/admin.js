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

// --- Saved restaurants and their menus (M3) ---------------------------------------

const restaurantsEl = document.getElementById('restaurants');
let openPanel = null; // { id, kind: 'view' | 'replace' }

async function loadRestaurants() {
  try {
    const { restaurants } = await api('/api/admin/restaurants');
    await drawRestaurants(restaurants);
  } catch (err) {
    render(restaurantsEl, h('p', { class: 'alert alert--bad' }, err.message));
  }
}

async function panelFor(r) {
  if (openPanel?.id !== r.id) return null;
  if (openPanel.kind === 'view') {
    const { categories } = await api(`/api/admin/restaurants/${r.id}/menu`);
    if (!categories.length) return h('p', { class: 'muted small' }, 'No saved menu.');
    return h(
      'div',
      { class: 'stack stack--tight small' },
      categories.map((c) =>
        h('p', {}, h('span', { class: 'strong' }, `${c.name}: `), c.items.map((i) => (i.portion ? `${i.name} (${i.portion})` : i.name)).join(', ')),
      ),
    );
  }
  const textarea = h('textarea', { class: 'input textarea', rows: '7', spellcheck: 'false', 'aria-label': `New menu for ${r.name}` });
  const msg = h('p', { class: 'hint', 'aria-live': 'polite' });
  const save = h('button', { class: 'button button--small', type: 'button' }, 'Save menu');
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const res = await api(`/api/admin/restaurants/${r.id}/menu`, { method: 'PUT', body: { menuText: textarea.value } });
      openPanel = null;
      await loadRestaurants();
      restaurantsEl.prepend(h('p', { class: 'alert alert--ok', role: 'status' }, `${r.name}: saved ${res.itemCount} items.`));
    } catch (err) {
      msg.className = 'hint hint--bad';
      msg.textContent = err.message;
      save.disabled = false;
    }
  });
  return h('div', { class: 'stack stack--tight' }, h('p', { class: 'muted small' }, 'Paste the new menu (same formats as when creating an outing).'), textarea, msg, save);
}

async function drawRestaurants(restaurants) {
  if (!restaurants.length) return render(restaurantsEl, h('p', { class: 'muted' }, 'None yet. They’re saved when someone creates an outing.'));
  const rows = [];
  for (const r of restaurants) {
    const toggle = (kind) => () => {
      openPanel = openPanel?.id === r.id && openPanel.kind === kind ? null : { id: r.id, kind };
      drawRestaurants(restaurants);
    };
    rows.push(
      h(
        'div',
        { class: 'restaurant stack stack--tight' },
        h('p', { class: 'strong' }, r.name),
        h(
          'p',
          { class: 'muted small' },
          `${r.itemCount} item${r.itemCount === 1 ? '' : 's'} · ${r.outingCount} outing${r.outingCount === 1 ? '' : 's'}`,
        ),
        h(
          'div',
          { class: 'row' },
          r.itemCount ? h('button', { class: 'link-button', type: 'button', onclick: toggle('view') }, 'View menu') : null,
          h('button', { class: 'link-button', type: 'button', onclick: toggle('replace') }, r.itemCount ? 'Replace menu' : 'Add menu'),
          h(
            'button',
            {
              class: 'link-button link-button--bad',
              type: 'button',
              onclick: async () => {
                if (!confirm(`Delete ${r.name} and its saved menu? Past outings keep their menus.`)) return;
                try {
                  await api(`/api/admin/restaurants/${r.id}`, { method: 'DELETE' });
                  if (openPanel?.id === r.id) openPanel = null;
                  loadRestaurants();
                } catch (err) {
                  alert(err.message);
                }
              },
            },
            'Delete',
          ),
        ),
        await panelFor(r),
      ),
    );
  }
  render(restaurantsEl, rows);
}

loadRestaurants();

// --- Host passcode ------------------------------------------------------------------

const passState = document.getElementById('passcode-state');
const passForm = document.getElementById('passcode-form');
const passInput = document.getElementById('new-passcode');
const passMsg = document.getElementById('passcode-msg');

function showPasscode({ set, updatedAt }) {
  passState.textContent = set ? 'Set' : 'Not set';
  passState.className = set ? 'chip' : 'chip chip--bad';
  if (!set) {
    passMsg.className = 'hint hint--bad';
    passMsg.textContent = 'Not set: nobody can create outings on the public address.';
  } else if (updatedAt) {
    passMsg.className = 'hint';
    passMsg.textContent = `Last changed ${new Date(updatedAt).toLocaleString()}.`;
  }
}

passForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if ([...passInput.value].length < 6) {
    passMsg.className = 'hint hint--bad';
    passMsg.textContent = 'Use at least 6 characters.';
    return;
  }
  try {
    const res = await api('/api/admin/host-passcode', { method: 'PUT', body: { passcode: passInput.value } });
    passInput.value = '';
    showPasscode(res);
    passMsg.className = 'hint hint--ok';
    passMsg.textContent = '✓ Saved. Phones that used the old passcode need the new one.';
  } catch (err) {
    passMsg.className = 'hint hint--bad';
    passMsg.textContent = err.message;
  }
});

api('/api/admin/host-passcode').then(showPasscode).catch(() => {});
