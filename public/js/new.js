// Create outing: host passcode (public address), then name, restaurant (saved
// or new, with a pasted menu), host's name.

import { h, api, ApiError, rememberOuting } from './lib.js';

const form = document.getElementById('create-form');
const select = document.getElementById('restaurant');
const newName = document.getElementById('restaurant-name');
const formError = document.getElementById('form-error');
const submit = form.querySelector('button[type="submit"]');
const menuField = document.getElementById('menu-field');
const menuText = document.getElementById('menu-text');
const menuPreview = document.getElementById('menu-preview');
const menuNote = document.getElementById('restaurant-menu-note');
const itemCounts = new Map();

function syncRestaurantInput() {
  const isNew = select.value === 'new';
  newName.hidden = !isNew;
  menuField.hidden = !isNew;
  const count = itemCounts.get(select.value);
  menuNote.hidden = isNew;
  menuNote.textContent = count
    ? `Uses its saved menu (${count} items). You can change this outing's copy after creating it.`
    : 'No saved menu yet. You can paste one in after creating the outing.';
}

// Live preview of the pasted menu: what will be imported, or what's wrong.
let previewTimer;
let previewSeq = 0;
menuText.addEventListener('input', () => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(previewMenu, 400);
});

async function previewMenu() {
  const text = menuText.value;
  const seq = ++previewSeq;
  if (!text.trim()) {
    menuPreview.textContent = '';
    menuPreview.className = 'hint';
    return;
  }
  try {
    const p = await api('/api/menu/preview', { method: 'POST', body: { menuText: text } });
    if (seq !== previewSeq) return;
    if (p.errorCount) {
      const e = p.errors[0];
      menuPreview.className = 'hint hint--bad';
      menuPreview.textContent = `${e.line ? `Line ${e.line}: ` : ''}${e.message}${p.errorCount > 1 ? ` (+${p.errorCount - 1} more)` : ''}`;
    } else {
      const cats = p.categories.map((c) => c.name);
      const shown = cats.slice(0, 4).join(', ') + (cats.length > 4 ? `, +${cats.length - 4} more` : '');
      menuPreview.className = 'hint hint--ok';
      menuPreview.textContent =
        `✓ ${p.itemCount} items in ${cats.length} ${cats.length === 1 ? 'category' : 'categories'}: ${shown}.` +
        (p.warningCount ? ` ${p.warningCount} note${p.warningCount > 1 ? 's' : ''}: ${p.warnings[0].message}` : '');
    }
  } catch {
    // Preview is a convenience; the server checks again on Create.
  }
}
select.addEventListener('change', () => {
  syncRestaurantInput();
  if (select.value === 'new') newName.focus();
});

async function loadRestaurants() {
  try {
    const { restaurants } = await api('/api/restaurants');
    for (const r of restaurants) {
      itemCounts.set(String(r.id), r.itemCount);
      select.append(h('option', { value: String(r.id) }, r.itemCount ? `${r.name} (${r.itemCount} items)` : r.name));
    }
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
  if (select.value === 'new') {
    body.restaurantName = newName.value;
    if (menuText.value.trim()) body.menuText = menuText.value;
  }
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
    if (err instanceof ApiError && err.code === 'passcode_required') {
      // The passcode was changed since this phone entered it.
      form.hidden = true;
      passForm.hidden = false;
      passError.textContent = err.message;
      passError.hidden = false;
      passInput.focus();
    } else if (err instanceof ApiError && err.field) {
      showFieldError(err.field, err.message);
    } else {
      formError.textContent = err.message;
      formError.hidden = false;
    }
  }
});

// --- Host passcode ----------------------------------------------------------------

const passForm = document.getElementById('passcode-form');
const passInput = document.getElementById('host-passcode');
const passError = passForm.querySelector('.field-error');

function showCreateForm() {
  passForm.hidden = true;
  form.hidden = false;
  loadRestaurants();
  document.getElementById('name').focus();
}

passForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  passError.hidden = true;
  const button = passForm.querySelector('button');
  button.disabled = true;
  try {
    await api('/api/create-access', { method: 'POST', body: { passcode: passInput.value } });
    showCreateForm();
  } catch (err) {
    passError.textContent = err.message;
    passError.hidden = false;
    passInput.select();
  } finally {
    button.disabled = false;
  }
});

async function start() {
  let access = { allowed: false, passcodeSet: true };
  try {
    access = await api('/api/create-access');
  } catch (err) {
    formError.textContent = err.message;
  }
  document.getElementById('access-loading').hidden = true;
  if (access.allowed) return showCreateForm();
  if (!access.passcodeSet) {
    document.getElementById('create-closed').hidden = false;
    return;
  }
  passForm.hidden = false;
  passInput.focus();
}

start();
