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
