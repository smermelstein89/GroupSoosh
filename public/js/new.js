// Create outing: name, restaurant (saved or new), host's name.
// A menu for a new restaurant is added in M3 (paste-in import).

import { h, api, ApiError, rememberOuting } from './lib.js';

const form = document.getElementById('create-form');
const select = document.getElementById('restaurant');
const newName = document.getElementById('restaurant-name');
const formError = document.getElementById('form-error');
const submit = form.querySelector('button[type="submit"]');

function syncRestaurantInput() {
  newName.hidden = select.value !== 'new';
}
select.addEventListener('change', () => {
  syncRestaurantInput();
  if (select.value === 'new') newName.focus();
});

async function loadRestaurants() {
  try {
    const { restaurants } = await api('/api/restaurants');
    for (const r of restaurants) select.append(h('option', { value: String(r.id) }, r.name));
    // Default to the most likely choice: a saved restaurant if there is one.
    if (restaurants.length) select.value = String(restaurants[0].id);
  } catch {
    // The list is a convenience; typing a new name still works.
  }
  syncRestaurantInput();
}

function showFieldError(field, message) {
  for (const el of form.querySelectorAll('.field-error')) {
    const match = el.dataset.for === field;
    el.hidden = !match;
    if (match) el.textContent = message;
  }
}

function clearErrors() {
  for (const el of form.querySelectorAll('.field-error')) el.hidden = true;
  formError.hidden = true;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearErrors();
  // By id: form.name would be the form's own name attribute, not the input.
  const body = {
    name: document.getElementById('name').value,
    hostName: document.getElementById('host-name').value,
  };
  if (select.value === 'new') body.restaurantName = newName.value;
  else body.restaurantId = Number(select.value);

  submit.disabled = true;
  submit.textContent = 'Creating…';
  try {
    const created = await api('/api/outings', { method: 'POST', body });
    rememberOuting({
      publicId: created.publicId,
      name: created.name,
      restaurantName: created.restaurantName,
      role: 'host',
      hostUrl: created.hostUrl,
    });
    location.href = `/o/${created.publicId}/host/share`;
  } catch (err) {
    submit.disabled = false;
    submit.textContent = 'Create outing';
    if (err instanceof ApiError && err.field) {
      showFieldError(err.field, err.message);
    } else {
      formError.textContent = err.message;
      formError.hidden = false;
    }
  }
});

loadRestaurants();
