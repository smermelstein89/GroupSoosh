// Join: /j/:roomCode. Shows the outing, asks for a display name.
// The same phone coming back skips straight to the outing (requirement R4).

import { h, render, api, ApiError, pathPart, rememberOuting, pageMessage } from './lib.js';

const main = document.getElementById('main');
const code = pathPart('/j/').toUpperCase();

async function start() {
  let info;
  try {
    info = await api(`/api/join/${encodeURIComponent(code)}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return pageMessage(main, 'Outing not found', `No open outing has the room code ${code}. Check it with the host.`, {
        href: '/',
        label: 'Enter a different code',
      });
    }
    return pageMessage(main, 'Something went wrong', err.message, { href: location.pathname, label: 'Try again' });
  }

  const { outing } = info;
  if (info.alreadyJoined) {
    location.replace(`/o/${outing.publicId}`);
    return;
  }
  document.title = `Join ${outing.name} · GroupSoosh`;

  const nameInput = h('input', {
    id: 'display-name',
    class: 'input',
    maxlength: '30',
    autocomplete: 'given-name',
    placeholder: 'What the table calls you',
    required: true,
  });
  const fieldError = h('p', { class: 'field-error', role: 'alert', hidden: true });
  const button = h('button', { class: 'button button--block', type: 'submit' }, 'Join');

  const form = h(
    'form',
    { class: 'card stack', novalidate: true },
    h('div', { class: 'field' }, h('label', { for: 'display-name' }, 'Your name'), nameInput, fieldError),
    button,
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    fieldError.hidden = true;
    button.disabled = true;
    button.textContent = 'Joining…';
    try {
      const joined = await api(`/api/join/${encodeURIComponent(code)}`, {
        method: 'POST',
        body: { displayName: nameInput.value },
      });
      rememberOuting({
        publicId: joined.publicId,
        name: outing.name,
        restaurantName: outing.restaurantName,
        role: 'guest',
      });
      location.href = `/o/${joined.publicId}`;
    } catch (err) {
      button.disabled = false;
      button.textContent = 'Join';
      fieldError.textContent = err.message;
      fieldError.hidden = false;
      nameInput.focus();
    }
  });

  render(
    main,
    h('p', { class: 'eyebrow' }, `Room ${code}`),
    h('h1', {}, outing.name),
    h('p', { class: 'muted' }, outing.restaurantName),
    form,
    h('p', { class: 'hint' }, 'Been here before on another phone? Use your rejoin link instead, or ask the host for a new one.'),
  );
  nameInput.focus();
}

start();
