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

// --- Orders (M4) -------------------------------------------------------------------

export const MAX_QUANTITY = 99;

/**
 * A submitted order: [{ itemId, quantity }], each item once, quantity 1–99.
 * Whether the items belong to this outing is checked by the order service.
 */
export function cleanOrderItems(value) {
  if (!Array.isArray(value)) throw new ValidationError('items', 'Send the order as a list of items.');
  if (value.length > 500) throw new ValidationError('items', 'That order has too many different items.');
  const seen = new Set();
  return value.map((entry) => {
    const itemId = entry?.itemId;
    const quantity = entry?.quantity;
    if (!Number.isSafeInteger(itemId) || itemId < 1) throw new ValidationError('items', 'An item in the order is not valid.');
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      throw new ValidationError('items', `Each quantity must be between 1 and ${MAX_QUANTITY}.`);
    }
    if (seen.has(itemId)) throw new ValidationError('items', 'An item appears twice in the order.');
    seen.add(itemId);
    return { itemId, quantity };
  });
}

export function cleanRoundId(value) {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 1) throw new ValidationError('roundId', 'Round is not valid.');
  return value;
}

/** ?round=<number> on the sheet: null means the current round. */
export function cleanRoundNumber(value) {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^[1-9]\d{0,5}$/.test(value)) throw new ValidationError('round', 'Round is not valid.');
  return Number(value);
}
