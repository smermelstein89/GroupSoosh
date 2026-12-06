/**
 * Paste-in menu import (decision D5). Turns pasted text into categories and
 * items, in the order they were pasted. Pure: no database, no HTTP.
 *
 * Three formats, detected automatically:
 *
 * 1. Copied from a spreadsheet (tab-separated). A header row names the columns:
 *      Type / Category | Menu item / Name | Portion | # / Number | Description | Price
 *    Other columns (totals, people's names) are ignored. Without a header row
 *    the columns are taken as Category, Name, Portion. A blank category cell
 *    repeats the one above (as with merged cells).
 *
 * 2. CSV with the same header row (the header is required, so a comma in a
 *    plain list isn't mistaken for CSV).
 *
 * 3. One item per line, under category headings:
 *      Sashimi:                 a heading ends with ":" (or starts with "#", or is in [brackets])
 *      12. Salmon | 1 piece     optional number before "." or ")", then name,
 *      Tuna (1 piece)           then portion and price after " | ", or a
 *      Miso | 1 order | $3.50   portion in brackets at the end
 */

export const LIMITS = { categories: 60, items: 500, categoryName: 60, name: 100, portion: 40, itemNumber: 10, description: 500 };

const DEFAULT_CATEGORY = 'Menu';
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

const clean = (s) => String(s ?? '').replace(CONTROL, ' ').trim().replace(/\s+/g, ' ');
const length = (s) => [...s].length;

/** "$12.50", "12.5", "12" → cents; "" → null; anything else → undefined (invalid). */
export function parsePrice(text) {
  const s = clean(text).replace(/^\$\s*/, '');
  if (s === '') return null;
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(s)) return undefined;
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

// --- Header detection -----------------------------------------------------------

const HEADER_PATTERNS = [
  ['itemNumber', /^(#|no\.?|num(ber)?|item ?(#|no\.?|num(ber)?)|code)$/],
  ['category', /^(type|category|section|course|group)$/],
  ['name', /^(menu ?item|item|items|name|item name|dish)$/],
  ['portion', /^(portion.*|serving.*|size|amount)$/],
  ['description', /^(desc.*|details?)$/],
  ['price', /^(price.*|cost)$/],
];

function headerMap(cells) {
  const map = {};
  cells.forEach((cell, i) => {
    const label = clean(cell).toLowerCase();
    for (const [field, pattern] of HEADER_PATTERNS) {
      if (pattern.test(label) && map[field] === undefined) {
        map[field] = i;
        break;
      }
    }
  });
  return map.name === undefined ? null : map;
}

// --- Splitting ---------------------------------------------------------------------

/** RFC 4180-style CSV: quoted fields may hold commas, quotes ("") and newlines. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else {
        if (c === '\n') line++;
        field += c;
      }
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push({ cells: row, line: rowLine });
      row = [];
      field = '';
      rowLine = ++line;
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push({ cells: row, line: rowLine });
  }
  return rows;
}

const splitTabs = (lines) => lines.map((text, i) => ({ cells: text.split('\t'), line: i + 1 }));

// --- The result builder ----------------------------------------------------------------

function builder() {
  const categories = [];
  const byName = new Map();
  const errors = [];
  const warnings = [];
  let itemCount = 0;
  let current = null;

  function category(rawName, line) {
    let name = clean(rawName) || DEFAULT_CATEGORY;
    if (length(name) > LIMITS.categoryName) {
      errors.push({ line, message: `Category "${name.slice(0, 30)}…" is longer than ${LIMITS.categoryName} characters.` });
      name = [...name].slice(0, LIMITS.categoryName).join('');
    }
    const key = name.toLowerCase();
    let cat = byName.get(key);
    if (!cat) {
      if (categories.length === LIMITS.categories) {
        errors.push({ line, message: `More than ${LIMITS.categories} categories.` });
      }
      cat = { name, items: [], seen: new Set() };
      byName.set(key, cat);
      categories.push(cat);
    }
    current = cat;
    return cat;
  }

  function item(cat, fields, line) {
    const name = clean(fields.name);
    if (!name) {
      errors.push({ line, message: 'This row has no item name.' });
      return;
    }
    const out = {
      itemNumber: clean(fields.itemNumber) || null,
      name,
      portion: clean(fields.portion) || null,
      description: clean(fields.description) || null,
      priceCents: null,
    };
    const tooLong = (value, max, label) => {
      if (value && length(value) > max) errors.push({ line, message: `${label} of "${name.slice(0, 40)}" is longer than ${max} characters.` });
    };
    tooLong(out.name, LIMITS.name, 'The name');
    tooLong(out.portion, LIMITS.portion, 'The portion');
    tooLong(out.itemNumber, LIMITS.itemNumber, 'The item number');
    tooLong(out.description, LIMITS.description, 'The description');

    if (fields.price != null && clean(fields.price) !== '') {
      const cents = parsePrice(fields.price);
      if (cents === undefined) warnings.push({ line, message: `Price "${clean(fields.price)}" for ${name} isn't a number; left blank.` });
      else out.priceCents = cents;
    }

    const key = `${name}\u0000${out.portion ?? ''}`.toLowerCase();
    if (cat.seen.has(key)) warnings.push({ line, message: `${name} appears twice in ${cat.name}.` });
    cat.seen.add(key);

    itemCount++;
    if (itemCount === LIMITS.items + 1) errors.push({ line, message: `More than ${LIMITS.items} items.` });
    cat.items.push(out);
  }

  return {
    category,
    item,
    current: () => current,
    errors,
    warnings,
    result(format) {
      const cats = categories
        .filter((c) => c.items.length > 0)
        .map(({ name, items }) => ({ name, items }));
      if (itemCount === 0 && errors.length === 0) errors.push({ line: null, message: 'No menu items found.' });
      return { format, categories: cats, itemCount, errors, warnings };
    },
  };
}

// --- Table formats (tab-separated, CSV) -----------------------------------------------

function parseTable(rows, format) {
  const b = builder();
  const nonEmpty = rows.filter((r) => r.cells.some((c) => clean(c) !== ''));
  if (nonEmpty.length === 0) return b.result(format);

  let map = headerMap(nonEmpty[0].cells);
  let body = nonEmpty;
  if (map) body = nonEmpty.slice(1);
  else map = { category: 0, name: 1, portion: 2 };

  const cell = (r, field) => (map[field] === undefined ? '' : (r.cells[map[field]] ?? ''));
  for (const r of body) {
    const used = ['category', 'name', 'portion', 'itemNumber', 'description', 'price'].map((f) => clean(cell(r, f)));
    if (used.every((v) => v === '')) continue; // e.g. a row with only a total in it
    const catName = clean(cell(r, 'category'));
    const cat = catName || !b.current() ? b.category(catName, r.line) : b.current();
    b.item(
      cat,
      {
        name: cell(r, 'name'),
        portion: cell(r, 'portion'),
        itemNumber: cell(r, 'itemNumber'),
        description: cell(r, 'description'),
        price: map.price === undefined ? null : cell(r, 'price'),
      },
      r.line,
    );
  }
  return b.result(format);
}

// --- Line format -------------------------------------------------------------------------

const HEADING = /^(?:#+\s*(.+?)\s*#*|\[(.+)\]|(.+?):)$/;
const LEADING_NUMBER = /^(?:#\s*)?([0-9]{1,4}[A-Za-z]{0,2}|[A-Za-z]{1,2}[0-9]{1,3})[.)]\s+(.+)$|^#\s*([0-9]{1,4}[A-Za-z]{0,2})\s+(.+)$/;
const TRAILING_PORTION = /^(.+?)\s*\(([^()]*\b(?:pc|pcs|piece|pieces|roll|rolls|order|orders|oz|serving|bowl|cup)\b[^()]*)\)$/i;

function parseLines(lines) {
  const b = builder();
  lines.forEach((raw, i) => {
    const line = i + 1;
    const text = clean(raw);
    if (!text) return;

    const heading = text.match(HEADING);
    if (heading && !text.includes(' | ')) {
      b.category(heading[1] ?? heading[2] ?? heading[3], line);
      return;
    }

    let rest = text;
    let itemNumber = null;
    const num = rest.match(LEADING_NUMBER);
    if (num) {
      itemNumber = num[1] ?? num[3];
      rest = num[2] ?? num[4];
    }

    let [name, portion = '', price = null, ...extra] = rest.split(/\s+\|\s+|\s*\t\s*/);
    if (extra.length) b.warnings.push({ line, message: `Extra text after the price was ignored: "${extra.join(' | ')}"` });
    if (!portion) {
      const m = name.match(TRAILING_PORTION);
      if (m) [, name, portion] = m;
    }
    // "Miso | $3.50": a price in the portion slot.
    if (price == null && parsePrice(portion) != null && /^\$?\s*\d/.test(portion)) {
      price = portion;
      portion = '';
    }
    const cat = b.current() ?? b.category(DEFAULT_CATEGORY, line);
    b.item(cat, { name, portion, itemNumber, price }, line);
  });
  return b.result('lines');
}

// --- Entry point -------------------------------------------------------------------------

/** Parses pasted menu text. `errors` non-empty means it must not be saved. */
export function parseMenuText(text) {
  if (typeof text !== 'string') {
    return { format: null, categories: [], itemCount: 0, errors: [{ line: null, message: 'Paste a menu.' }], warnings: [] };
  }
  const normalised = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = normalised.split('\n');

  if (lines.some((l) => l.includes('\t'))) return parseTable(splitTabs(lines), 'tsv');

  const first = lines.find((l) => l.trim() !== '') ?? '';
  if (first.includes(',')) {
    const rows = parseCsv(normalised);
    if (rows.length && headerMap(rows[0].cells)) return parseTable(rows, 'csv');
  }
  return parseLines(lines);
}

/** A short summary for the paste box preview. */
export function summarise(parsed) {
  return {
    format: parsed.format,
    itemCount: parsed.itemCount,
    categories: parsed.categories.map((c) => ({ name: c.name, itemCount: c.items.length })),
    errors: parsed.errors.slice(0, 10),
    errorCount: parsed.errors.length,
    warnings: parsed.warnings.slice(0, 10),
    warningCount: parsed.warnings.length,
  };
}
