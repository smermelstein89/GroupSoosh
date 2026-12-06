// Home: join by room code, create an outing, and this browser's "My outings".

import { h, render, myOutings, forgetOuting } from './lib.js';

const form = document.getElementById('join-form');
const input = document.getElementById('room-code');
const error = document.getElementById('join-error');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const code = input.value.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== 6 || [...code].some((c) => !ALPHABET.includes(c))) {
    error.textContent = 'Room codes are 6 letters and numbers, like K7HQ2M.';
    error.hidden = false;
    input.focus();
    return;
  }
  location.href = `/j/${code}`;
});
input.addEventListener('input', () => {
  error.hidden = true;
});

function showMyOutings() {
  const list = myOutings();
  const section = document.getElementById('my-outings');
  section.hidden = list.length === 0;
  render(
    document.getElementById('my-outings-list'),
    list.map((o) => {
      const href = o.role === 'host' ? `/o/${o.publicId}/host` : `/o/${o.publicId}`;
      const remove = h(
        'button',
        { class: 'link-button', type: 'button', 'aria-label': `Remove ${o.name} from this list` },
        'Remove',
      );
      remove.addEventListener('click', () => {
        forgetOuting(o.publicId);
        showMyOutings();
      });
      return h(
        'li',
        { class: 'list__item' },
        h(
          'a',
          { class: 'list__main', href },
          h('span', { class: 'list__title' }, o.name),
          h('span', { class: 'muted' }, `${o.restaurantName} · ${o.role === 'host' ? 'Host' : 'Guest'}`),
        ),
        remove,
      );
    }),
  );
}

showMyOutings();
