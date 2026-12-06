// M3: menus. The first two tests are the milestone's "done when" checks.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers/server.js';
import { makeClient } from './helpers/client.js';
import { parseMenuText } from '../src/menu-import.js';

// The menu columns of "AYCE Sushi.xlsx" (Type, Menu item, Portion per order),
// as copied out of the spreadsheet. 121 items in 14 categories.
const FIXTURE = fs.readFileSync(new URL('./fixtures/ayce-sushi-menu.tsv', import.meta.url), 'utf8');
const FIXTURE_ROWS = FIXTURE.trim().split('\n').slice(1).map((l) => l.split('\t'));

let srv;
before(async () => {
  srv = await startTestServer({ env: { ADMIN_PEERS: '127.0.0.1' } });
});
after(async () => {
  await srv.close();
});

const phone = () => makeClient(srv.baseUrl);
let restaurantCounter = 0;

async function createOuting(body = {}, host = phone()) {
  const res = await host.post('/api/outings', {
    name: 'Friday sushi',
    restaurantName: `Sushi Place ${++restaurantCounter}`,
    hostName: 'Host',
    ...body,
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return { host, ...res.data };
}

const flatten = (menu) => menu.categories.flatMap((c) => c.items.map((i) => [c.name, i.name, i.portion]));

async function menuOf(client, publicId) {
  const res = await client.get(`/api/outings/${publicId}/menu`);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}

async function restaurantIdByName(name) {
  const { restaurants } = (await phone().get('/api/restaurants')).data;
  return restaurants.find((r) => r.name === name).id;
}

// --- Done-when checks -------------------------------------------------------------

test('done when: the 121-row spreadsheet imports in its original order', async () => {
  assert.equal(FIXTURE_ROWS.length, 121);
  const { host, publicId, roomCode } = await createOuting({ menuText: FIXTURE });

  const menu = await menuOf(host, publicId);
  assert.deepEqual(flatten(menu), FIXTURE_ROWS);
  assert.equal(menu.categories.length, 14);
  assert.equal(menu.categories[0].name, 'Sushi Bar Appetizer');
  assert.equal(menu.categories.at(-1).name, 'Dessert');

  // A guest sees the same menu.
  const guest = phone();
  await guest.post(`/api/join/${roomCode}`, { displayName: 'Guest' });
  assert.deepEqual(flatten(await menuOf(guest, publicId)), FIXTURE_ROWS);
});

test("done when: editing the saved menu leaves an existing outing's menu unchanged", async () => {
  const first = await createOuting({ menuText: FIXTURE });
  const restaurantId = await restaurantIdByName(first.restaurantName);
  const admin = phone();

  const replaced = await admin.raw('PUT', `/api/admin/restaurants/${restaurantId}/menu`, {
    json: { menuText: 'Specials:\nOmakase | 1 order | $40\nUni | 2 pieces' },
  });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.data));

  // The existing outing still has all 121 items, in order.
  assert.deepEqual(flatten(await menuOf(first.host, first.publicId)), FIXTURE_ROWS);

  // A new outing at the same restaurant gets the edited menu.
  const second = await createOuting({ restaurantId, restaurantName: undefined });
  assert.deepEqual(flatten(await menuOf(second.host, second.publicId)), [
    ['Specials', 'Omakase', '1 order'],
    ['Specials', 'Uni', '2 pieces'],
  ]);

  // Deleting the restaurant doesn't touch either outing.
  assert.equal((await admin.raw('DELETE', `/api/admin/restaurants/${restaurantId}`, { json: {} })).status, 200);
  assert.deepEqual(flatten(await menuOf(first.host, first.publicId)), FIXTURE_ROWS);
  assert.equal((await menuOf(second.host, second.publicId)).categories[0].items.length, 2);
});

// --- Parser ----------------------------------------------------------------------------

test('parser: the whole spreadsheet pasted, totals and people columns are ignored', () => {
  const pasted = [
    'Type\tMenu item\tPortion per order\tTable total\t\tAlex\tSam',
    'Sashimi\tSalmon\t1 piece\t6\t\t4\t2',
    'Sashimi\tTuna\t1 piece\t\t\t\t',
    '\t\t\t\t\t\t',
    'Soup\tMiso\t1 order\t1\t\t1\t',
    '\t\t\t7\t\t\t',
  ].join('\r\n');
  const parsed = parseMenuText(pasted);
  assert.equal(parsed.format, 'tsv');
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.categories.map((c) => [c.name, c.items.map((i) => `${i.name}/${i.portion}`)]),
    [
      ['Sashimi', ['Salmon/1 piece', 'Tuna/1 piece']],
      ['Soup', ['Miso/1 order']],
    ],
  );
  assert.ok(!JSON.stringify(parsed).includes('Alex'));
});

test('parser: tab-separated without a header uses Category, Name, Portion; blank category repeats', () => {
  const parsed = parseMenuText('Rolls\tCalifornia\t1 roll\n\tSpider\t1 roll\nSoup\tMiso\t');
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.categories.map((c) => [c.name, c.items.map((i) => [i.name, i.portion])]),
    [
      ['Rolls', [['California', '1 roll'], ['Spider', '1 roll']]],
      ['Soup', [['Miso', null]]],
    ],
  );
});

test('parser: CSV with a header, quoted commas, numbers and prices', () => {
  const parsed = parseMenuText(
    'Category,#,Name,Portion,Price,Description\n' +
      'Rolls,12A,"Crab, Cheese & Avocado",1 roll,$8.50,"Says ""spicy"""\n' +
      'Rolls,13,Spider,1 roll,9,\n',
  );
  assert.equal(parsed.format, 'csv');
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.categories[0].items[0], {
    itemNumber: '12A',
    name: 'Crab, Cheese & Avocado',
    portion: '1 roll',
    description: 'Says "spicy"',
    priceCents: 850,
  });
  assert.equal(parsed.categories[0].items[1].priceCents, 900);
});

test('parser: one item per line under headings', () => {
  const parsed = parseMenuText(
    [
      'Sashimi:',
      '1. Salmon | 1 piece',
      '2) Tuna (1 piece)',
      '',
      '## Soup',
      'Miso | 1 order | $3.50',
      'Wonton | $4',
      '[Dessert]',
      'Green Tea Ice Cream',
      'Crab, Cheese Wonton',
    ].join('\n'),
  );
  assert.equal(parsed.format, 'lines');
  assert.deepEqual(parsed.errors, []);
  const rows = parsed.categories.flatMap((c) =>
    c.items.map((i) => [c.name, i.itemNumber, i.name, i.portion, i.priceCents]),
  );
  assert.deepEqual(rows, [
    ['Sashimi', '1', 'Salmon', '1 piece', null],
    ['Sashimi', '2', 'Tuna', '1 piece', null],
    ['Soup', null, 'Miso', '1 order', 350],
    ['Soup', null, 'Wonton', null, 400],
    ['Dessert', null, 'Green Tea Ice Cream', null, null],
    ['Dessert', null, 'Crab, Cheese Wonton', null, null],
  ]);
});

test('parser: items before any heading go under "Menu"; duplicates warn; bad prices warn', () => {
  const parsed = parseMenuText('Salmon\nSalmon\nTuna | 1 piece | cheap');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.categories[0].name, 'Menu');
  assert.equal(parsed.warnings.length, 2);
});

test('parser: refuses empty pastes, rows without names and over-long fields', () => {
  assert.match(parseMenuText('   \n\n').errors[0].message, /No menu items/);
  assert.match(parseMenuText('Type\tMenu item\nSoup\t\nSoup\tMiso').errors[0].message, /no item name/);
  assert.equal(parseMenuText('Type\tMenu item\nSoup\t\nSoup\tMiso').errors[0].line, 2);
  assert.match(parseMenuText(`${'x'.repeat(101)}`).errors[0].message, /longer than 100/);
  const many = Array.from({ length: 501 }, (_, i) => `Item ${i}`).join('\n');
  assert.match(parseMenuText(many).errors[0].message, /More than 500 items/);
});

// --- API ---------------------------------------------------------------------------------

test('preview summarises a paste without saving anything', async () => {
  const before = (await phone().get('/api/restaurants')).data.restaurants.length;
  const res = await phone().post('/api/menu/preview', { menuText: FIXTURE });
  assert.equal(res.status, 200);
  assert.equal(res.data.itemCount, 121);
  assert.equal(res.data.categories.length, 14);
  assert.deepEqual(res.data.categories[1], { name: 'Sashimi', itemCount: 12 });
  assert.equal((await phone().get('/api/restaurants')).data.restaurants.length, before);
});

test('a bad paste refuses to create the outing and says which line', async () => {
  const res = await phone().post('/api/outings', {
    name: 'Bad',
    restaurantName: 'Bad Paste Place',
    hostName: 'Host',
    menuText: 'Type\tMenu item\nSoup\tMiso\nSoup\t',
  });
  assert.equal(res.status, 400);
  assert.equal(res.data.field, 'menuText');
  assert.match(res.data.message, /^Line 3: /);
  const names = (await phone().get('/api/restaurants')).data.restaurants.map((r) => r.name);
  assert.ok(!names.includes('Bad Paste Place'), 'nothing saved');
});

test('restaurants list item counts; a saved menu is copied into each new outing', async () => {
  const first = await createOuting({ menuText: 'Soup:\nMiso\nWonton' });
  const id = await restaurantIdByName(first.restaurantName);
  const listed = (await phone().get('/api/restaurants')).data.restaurants.find((r) => r.id === id);
  assert.equal(listed.itemCount, 2);

  const again = await createOuting({ restaurantId: id, restaurantName: undefined });
  assert.deepEqual(flatten(await menuOf(again.host, again.publicId)), [
    ['Soup', 'Miso', null],
    ['Soup', 'Wonton', null],
  ]);
});

test('pasting a menu for a restaurant that already has one is refused', async () => {
  const first = await createOuting({ menuText: 'Miso' });
  const byName = await phone().post('/api/outings', {
    name: 'Again',
    restaurantName: first.restaurantName.toUpperCase(),
    hostName: 'Host',
    menuText: 'Tuna',
  });
  assert.equal(byName.status, 400);
  assert.equal(byName.data.field, 'menuText');
  assert.match(byName.data.message, /already has a saved menu/);

  const id = await restaurantIdByName(first.restaurantName);
  const byId = await phone().post('/api/outings', { name: 'Again', restaurantId: id, hostName: 'Host', menuText: 'Tuna' });
  assert.equal(byId.status, 400);
});

test('an outing with no menu has an empty menu, and the host can paste one in', async () => {
  const { host, publicId } = await createOuting();
  assert.deepEqual((await menuOf(host, publicId)).categories, []);
  const res = await host.post(`/api/outings/${publicId}/host/menu/import`, { menuText: FIXTURE });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { ok: true, itemCount: 121, categoryCount: 14 });
  assert.deepEqual(flatten(await menuOf(host, publicId)), FIXTURE_ROWS);
});

test('only members read the menu, and only the host edits it', async () => {
  const { host, publicId, roomCode } = await createOuting({ menuText: 'Soup:\nMiso' });
  assert.equal((await phone().get(`/api/outings/${publicId}/menu`)).status, 401);

  const guest = phone();
  await guest.post(`/api/join/${roomCode}`, { displayName: 'Guest' });
  const menu = await menuOf(guest, publicId);
  const catId = menu.categories[0].id;
  const itemId = menu.categories[0].items[0].id;

  const attempts = [
    guest.post(`/api/outings/${publicId}/host/menu/import`, { menuText: 'Tuna' }),
    guest.post(`/api/outings/${publicId}/host/menu/categories`, { name: 'X' }),
    guest.raw('PATCH', `/api/outings/${publicId}/host/menu/items/${itemId}`, { json: { name: 'X' } }),
    guest.raw('DELETE', `/api/outings/${publicId}/host/menu/items/${itemId}`, { json: {} }),
    guest.post(`/api/outings/${publicId}/host/menu/categories/${catId}/items`, { name: 'X' }),
  ];
  for (const res of await Promise.all(attempts)) assert.equal(res.status, 403);
  assert.deepEqual(flatten(await menuOf(host, publicId)), [['Soup', 'Miso', null]]);
});

test('host edits the outing copy: add, rename, reorder, sold out, delete', async () => {
  const { host, publicId, restaurantName } = await createOuting({ menuText: 'Soup:\nMiso\nWonton\nSalad:\nHouse' });
  const base = `/api/outings/${publicId}/host/menu`;
  const v0 = (await menuOf(host, publicId)).version;
  let menu = await menuOf(host, publicId);
  const [soup, salad] = menu.categories;

  // Add a category and an item with every field.
  const dessert = await host.post(`${base}/categories`, { name: '  Dessert  ' });
  assert.equal(dessert.status, 201);
  const mochi = await host.post(`${base}/categories/${dessert.data.id}/items`, {
    name: 'Mochi',
    itemNumber: '99',
    portion: '2 pieces',
    description: 'Ice cream',
    priceCents: 450,
  });
  assert.equal(mochi.status, 201);

  // Rename, mark sold out, move.
  assert.equal((await host.raw('PATCH', `${base}/categories/${salad.id}`, { json: { name: 'Salads' } })).status, 200);
  const wonton = soup.items[1].id;
  assert.equal((await host.raw('PATCH', `${base}/items/${wonton}`, { json: { isAvailable: false, portion: '1 bowl' } })).status, 200);
  assert.equal((await host.post(`${base}/items/${wonton}/move`, { direction: 'up' })).status, 200);
  assert.equal((await host.post(`${base}/categories/${dessert.data.id}/move`, { direction: 'up' })).status, 200);
  // Moving past the top is a no-op, not an error.
  assert.equal((await host.post(`${base}/items/${wonton}/move`, { direction: 'up' })).status, 200);

  menu = await menuOf(host, publicId);
  assert.ok(menu.version > v0, 'version goes up so phones refresh');
  assert.deepEqual(
    menu.categories.map((c) => [c.name, c.items.map((i) => `${i.name}${i.isAvailable ? '' : ' (sold out)'}`)]),
    [
      ['Soup', ['Wonton (sold out)', 'Miso']],
      ['Dessert', ['Mochi']],
      ['Salads', ['House']],
    ],
  );
  assert.deepEqual(menu.categories[1].items[0], {
    id: mochi.data.id,
    itemNumber: '99',
    name: 'Mochi',
    portion: '2 pieces',
    description: 'Ice cream',
    priceCents: 450,
    isAvailable: true,
  });
  assert.equal(menu.categories[0].items[0].portion, '1 bowl');

  // A category with items can't be deleted; an empty one can.
  assert.equal((await host.raw('DELETE', `${base}/categories/${salad.id}`, { json: {} })).status, 409);
  assert.equal((await host.raw('DELETE', `${base}/items/${salad.items[0].id}`, { json: {} })).status, 200);
  assert.equal((await host.raw('DELETE', `${base}/categories/${salad.id}`, { json: {} })).status, 200);

  // The saved restaurant menu is untouched by all of this.
  const id = await restaurantIdByName(restaurantName);
  const saved = (await phone().get(`/api/admin/restaurants/${id}/menu`)).data;
  assert.deepEqual(
    saved.categories.map((c) => [c.name, c.items.map((i) => i.name)]),
    [
      ['Soup', ['Miso', 'Wonton']],
      ['Salad', ['House']],
    ],
  );
});

test('menu edits validate their input and ids', async () => {
  const { host, publicId } = await createOuting({ menuText: 'Miso' });
  const base = `/api/outings/${publicId}/host/menu`;
  const menu = await menuOf(host, publicId);
  const itemId = menu.categories[0].items[0].id;

  const bad = [
    [await host.raw('PATCH', `${base}/items/${itemId}`, { json: { name: '' } }), 400],
    [await host.raw('PATCH', `${base}/items/${itemId}`, { json: { priceCents: -1 } }), 400],
    [await host.raw('PATCH', `${base}/items/${itemId}`, { json: { isAvailable: 'no' } }), 400],
    [await host.raw('PATCH', `${base}/items/${itemId}`, { json: {} }), 400],
    [await host.raw('PATCH', `${base}/items/${itemId}`, { json: { name: 'x'.repeat(101) } }), 400],
    [await host.post(`${base}/items/${itemId}/move`, { direction: 'sideways' }), 400],
    [await host.raw('PATCH', `${base}/items/999999`, { json: { name: 'X' } }), 404],
    [await host.raw('PATCH', `${base}/items/abc`, { json: { name: 'X' } }), 404],
    [await host.post(`${base}/categories/999999/items`, { name: 'X' }), 404],
    [await host.post(`${base}/categories`, { name: 'x'.repeat(61) }), 400],
  ];
  for (const [res, status] of bad) assert.equal(res.status, status, JSON.stringify(res.data));
});

test("one outing's host can't edit another outing's items", async () => {
  const a = await createOuting({ menuText: 'Miso' });
  const b = await createOuting({ menuText: 'Tuna' });
  const bItem = (await menuOf(b.host, b.publicId)).categories[0].items[0].id;
  const res = await a.host.raw('PATCH', `/api/outings/${a.publicId}/host/menu/items/${bItem}`, { json: { name: 'Hacked' } });
  assert.equal(res.status, 404);
  assert.equal((await menuOf(b.host, b.publicId)).categories[0].items[0].name, 'Tuna');
});

test('once something is ordered, the menu cannot be replaced and that item cannot be deleted', async () => {
  const { host, publicId } = await createOuting({ menuText: 'Miso\nTuna' });
  const menu = await menuOf(host, publicId);
  const miso = menu.categories[0].items[0].id;

  // Orders arrive in M4; write one directly.
  const outing = srv.db.prepare('SELECT id FROM outings WHERE public_id = ?').get(publicId);
  const round = srv.db.prepare('SELECT id FROM rounds WHERE outing_id = ?').get(outing.id);
  const hostP = srv.db.prepare('SELECT id FROM participants WHERE outing_id = ? AND is_host = 1').get(outing.id);
  const orderId = srv.db
    .prepare('INSERT INTO orders (outing_id, round_id, participant_id) VALUES (?, ?, ?)')
    .run(outing.id, round.id, hostP.id).lastInsertRowid;
  srv.db
    .prepare('INSERT INTO order_items (order_id, outing_id, outing_item_id, quantity) VALUES (?, ?, ?, 2)')
    .run(orderId, outing.id, miso);

  const base = `/api/outings/${publicId}/host/menu`;
  const replace = await host.post(`${base}/import`, { menuText: 'Something else' });
  assert.equal(replace.status, 409);
  const del = await host.raw('DELETE', `${base}/items/${miso}`, { json: {} });
  assert.equal(del.status, 409);
  assert.match(del.data.message, /sold out/);
  // Sold out still works, and the unordered item can go.
  assert.equal((await host.raw('PATCH', `${base}/items/${miso}`, { json: { isAvailable: false } })).status, 200);
  assert.equal((await host.raw('DELETE', `${base}/items/${menu.categories[0].items[1].id}`, { json: {} })).status, 200);
});

test('admin lists restaurants with counts and refuses bad menus', async () => {
  const { restaurantName } = await createOuting({ menuText: FIXTURE });
  const admin = phone();
  const { restaurants } = (await admin.get('/api/admin/restaurants')).data;
  const r = restaurants.find((x) => x.name === restaurantName);
  assert.equal(r.itemCount, 121);
  assert.equal(r.outingCount, 1);

  const bad = await admin.raw('PUT', `/api/admin/restaurants/${r.id}/menu`, { json: { menuText: '' } });
  assert.equal(bad.status, 400);
  assert.equal((await admin.raw('PUT', '/api/admin/restaurants/999999/menu', { json: { menuText: 'Miso' } })).status, 404);
  assert.equal((await admin.raw('DELETE', '/api/admin/restaurants/999999', { json: {} })).status, 404);
  // Still 121: the bad paste changed nothing.
  assert.equal((await admin.get(`/api/admin/restaurants/${r.id}/menu`)).data.categories.flatMap((c) => c.items).length, 121);
});

test('admin restaurant endpoints are hidden from everyone but the admin peer', async () => {
  const other = await startTestServer();
  try {
    const c = makeClient(other.baseUrl);
    assert.equal((await c.get('/api/admin/restaurants')).status, 404);
    assert.equal((await c.raw('PUT', '/api/admin/restaurants/1/menu', { json: { menuText: 'x' } })).status, 404);
    assert.equal((await c.raw('DELETE', '/api/admin/restaurants/1', { json: {} })).status, 404);
  } finally {
    await other.close();
  }
});
