/**
 * Input validation, hand-written in one place (see the plan, section 2).
 * Each check returns the cleaned value or throws a ValidationError that the
 * error handler turns into a 400 with a message the page can show.
 */

export class ValidationError extends Error {
  constructor(field, message) {
    super(message);
    this.field = field;
    this.status = 400;
  }
}

// Control characters (including newlines and tabs) have no place in a name.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * A short, single-line text field: trimmed, inner whitespace collapsed,
 * length checked in characters (not bytes).
 */
export function cleanName(value, { field, label, max }) {
  if (typeof value !== 'string') {
    throw new ValidationError(field, `${label} is required.`);
  }
  if (CONTROL_CHARS.test(value)) {
    throw new ValidationError(field, `${label} can't contain line breaks or special characters.`);
  }
  const cleaned = value.trim().replace(/\s+/g, ' ');
  const length = [...cleaned].length;
  if (length === 0) {
    throw new ValidationError(field, `${label} is required.`);
  }
  if (length > max) {
    throw new ValidationError(field, `${label} can be at most ${max} characters.`);
  }
  return cleaned;
}

export const cleanOutingName = (v) => cleanName(v, { field: 'name', label: 'Outing name', max: 100 });
export const cleanRestaurantName = (v) =>
  cleanName(v, { field: 'restaurantName', label: 'Restaurant name', max: 100 });
export const cleanDisplayName = (v) => cleanName(v, { field: 'displayName', label: 'Your name', max: 30 });

/** A positive integer id sent by the browser (only ever used to pick a saved restaurant). */
export function cleanId(value, { field, label }) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError(field, `${label} is not valid.`);
  }
  return value;
}

// --- Menus (M3) -------------------------------------------------------------------

/** Like cleanName, but empty or missing means "none" (null). */
export function cleanOptional(value, opts) {
  if (value == null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  return cleanName(value, opts);
}

export const cleanCategoryName = (v) => cleanName(v, { field: 'name', label: 'Category name', max: 60 });

export function cleanPriceCents(value) {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 10_000_000) {
    throw new ValidationError('price', 'Price is not valid.');
  }
  return value;
}

const ITEM_FIELDS = {
  name: (v) => cleanName(v, { field: 'name', label: 'Item name', max: 100 }),
  itemNumber: (v) => cleanOptional(v, { field: 'itemNumber', label: 'Item number', max: 10 }),
  portion: (v) => cleanOptional(v, { field: 'portion', label: 'Portion', max: 40 }),
  description: (v) => cleanOptional(v, { field: 'description', label: 'Description', max: 500 }),
  priceCents: cleanPriceCents,
  isAvailable: (v) => {
    if (typeof v !== 'boolean') throw new ValidationError('isAvailable', 'Available must be true or false.');
    return v;
  },
};

/**
 * A menu item sent by the host. New items need a name; an update may send any
 * subset of fields, and only those change.
 */
export function cleanMenuItem(body, { partial = false } = {}) {
  const out = {};
  for (const [key, clean] of Object.entries(ITEM_FIELDS)) {
    if (body?.[key] !== undefined) out[key] = clean(body[key]);
  }
  if (!partial && out.name === undefined) ITEM_FIELDS.name(undefined);
  if (partial && Object.keys(out).length === 0) throw new ValidationError(null, 'Nothing to change.');
  return out;
}

export function cleanDirection(value) {
  if (value !== 'up' && value !== 'down') throw new ValidationError('direction', 'Direction must be up or down.');
  return value;
}

/** A pasted menu: a string up to the request size limit. */
export function cleanMenuText(value) {
  if (typeof value !== 'string' || value.trim() === '') throw new ValidationError('menuText', 'Paste a menu.');
  return value;
}
