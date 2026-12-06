/**
 * Menus (M3): saved restaurant menus, the snapshot into an outing, and edits
 * to an outing's own copy.
 *
 * Saved menus (menus / menu_categories / menu_items) are what a restaurant
 * offers. An outing gets a frozen copy (outing_categories / outing_items) when
 * it is created; orders point only at that copy, so editing or replacing a
 * saved menu never changes an outing that already exists (plan, section 4).
 */

import { ServiceError } from './outings.js';
import { ValidationError } from '../validate.js';

const now = () => new Date().toISOString();

const itemOut = (r) => ({
  id: r.id,
  itemNumber: r.item_number,
  name: r.name,
  portion: r.portion,
  description: r.description,
  priceCents: r.price_cents,
});

/** Groups item rows (already in display order) under their categories. */
function nest(categories, items, categoryKey, mapItem) {
  const byId = new Map(categories.map((c) => [c.id, { id: c.id, name: c.name, items: [] }]));
  for (const it of items) byId.get(it[categoryKey])?.items.push(mapItem(it));
  return [...byId.values()];
}

export function createMenuService(db) {
  const q = {
    restaurants: db.prepare(
      `SELECT r.id, r.name,
              (SELECT count(*) FROM menu_items mi JOIN menus m ON m.id = mi.menu_id
                WHERE m.restaurant_id = r.id AND mi.is_active = 1) AS item_count,
              (SELECT max(m.updated_at) FROM menus m WHERE m.restaurant_id = r.id) AS menu_updated_at,
              (SELECT count(*) FROM outings o WHERE o.restaurant_id = r.id) AS outing_count
         FROM restaurants r ORDER BY r.name COLLATE NOCASE`,
    ),
    restaurant: db.prepare('SELECT id, name FROM restaurants WHERE id = ?'),
    deleteRestaurant: db.prepare('DELETE FROM restaurants WHERE id = ?'),
    menuFor: db.prepare('SELECT id FROM menus WHERE restaurant_id = ? ORDER BY id LIMIT 1'),
    insertMenu: db.prepare('INSERT INTO menus (restaurant_id) VALUES (?)'),
    touchMenu: db.prepare('UPDATE menus SET updated_at = ? WHERE id = ?'),
    clearMenuItems: db.prepare('DELETE FROM menu_items WHERE menu_id = ?'),
    clearMenuCategories: db.prepare('DELETE FROM menu_categories WHERE menu_id = ?'),
    insertMenuCategory: db.prepare('INSERT INTO menu_categories (menu_id, name, sort_order) VALUES (?, ?, ?)'),
    insertMenuItem: db.prepare(
      `INSERT INTO menu_items (menu_id, category_id, item_number, name, portion, description, price_cents, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    menuCategories: db.prepare('SELECT id, name FROM menu_categories WHERE menu_id = ? ORDER BY sort_order, id'),
    menuItems: db.prepare(
      `SELECT mi.* FROM menu_items mi JOIN menu_categories mc ON mc.id = mi.category_id
        WHERE mi.menu_id = ? AND mi.is_active = 1 ORDER BY mc.sort_order, mc.id, mi.sort_order, mi.id`,
    ),
    menuItemCount: db.prepare('SELECT count(*) AS n FROM menu_items WHERE menu_id = ? AND is_active = 1'),

    // Snapshot
    snapshotCategories: db.prepare(
      `INSERT INTO outing_categories (outing_id, name, sort_order)
       SELECT ?, name, sort_order FROM menu_categories WHERE id = ?`,
    ),
    snapshotItems: db.prepare(
      `INSERT INTO outing_items (outing_id, outing_category_id, source_menu_item_id, item_number, name, portion,
                                 description, price_cents, sort_order)
       SELECT ?, ?, id, item_number, name, portion, description, price_cents, sort_order
         FROM menu_items WHERE category_id = ? AND menu_id = ? AND is_active = 1 ORDER BY sort_order, id`,
    ),

    // Outing copy
    outingCategories: db.prepare('SELECT * FROM outing_categories WHERE outing_id = ? ORDER BY sort_order, id'),
    outingItems: db.prepare(
      `SELECT oi.* FROM outing_items oi JOIN outing_categories oc ON oc.id = oi.outing_category_id
        WHERE oi.outing_id = ? ORDER BY oc.sort_order, oc.id, oi.sort_order, oi.id`,
    ),
    outingCategory: db.prepare('SELECT * FROM outing_categories WHERE id = ? AND outing_id = ?'),
    outingItem: db.prepare('SELECT * FROM outing_items WHERE id = ? AND outing_id = ?'),
    outingOrderedCount: db.prepare('SELECT count(*) AS n FROM order_items WHERE outing_id = ?'),
    clearOutingItems: db.prepare('DELETE FROM outing_items WHERE outing_id = ?'),
    clearOutingCategories: db.prepare('DELETE FROM outing_categories WHERE outing_id = ?'),
    insertOutingCategory: db.prepare('INSERT INTO outing_categories (outing_id, name, sort_order) VALUES (?, ?, ?)'),
    insertOutingItem: db.prepare(
      `INSERT INTO outing_items (outing_id, outing_category_id, item_number, name, portion, description, price_cents, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    nextCategoryOrder: db.prepare('SELECT coalesce(max(sort_order), 0) + 1 AS n FROM outing_categories WHERE outing_id = ?'),
    nextItemOrder: db.prepare(
      'SELECT coalesce(max(sort_order), 0) + 1 AS n FROM outing_items WHERE outing_category_id = ? AND outing_id = ?',
    ),
    renameCategory: db.prepare('UPDATE outing_categories SET name = ? WHERE id = ? AND outing_id = ?'),
    setCategoryOrder: db.prepare('UPDATE outing_categories SET sort_order = ? WHERE id = ? AND outing_id = ?'),
    categoryItemCount: db.prepare('SELECT count(*) AS n FROM outing_items WHERE outing_category_id = ? AND outing_id = ?'),
    deleteCategory: db.prepare('DELETE FROM outing_categories WHERE id = ? AND outing_id = ?'),
    updateItem: db.prepare(
      `UPDATE outing_items SET item_number = ?, name = ?, portion = ?, description = ?, price_cents = ?, is_available = ?
        WHERE id = ? AND outing_id = ?`,
    ),
    setItemOrder: db.prepare('UPDATE outing_items SET sort_order = ? WHERE id = ? AND outing_id = ?'),
    deleteItem: db.prepare('DELETE FROM outing_items WHERE id = ? AND outing_id = ?'),
    itemsInCategory: db.prepare(
      'SELECT id, sort_order FROM outing_items WHERE outing_category_id = ? AND outing_id = ? ORDER BY sort_order, id',
    ),
    bumpVersion: db.prepare('UPDATE outings SET version = version + 1 WHERE id = ?'),
  };

  /** Writes parsed categories and items under a saved menu (replacing what was there). */
  function writeSavedMenu(menuId, categories) {
    q.clearMenuItems.run(menuId);
    q.clearMenuCategories.run(menuId);
    categories.forEach((cat, ci) => {
      const catId = q.insertMenuCategory.run(menuId, cat.name, ci + 1).lastInsertRowid;
      cat.items.forEach((it, ii) => {
        q.insertMenuItem.run(menuId, catId, it.itemNumber, it.name, it.portion, it.description, it.priceCents, ii + 1);
      });
    });
    q.touchMenu.run(now(), menuId);
  }

  function writeOutingMenu(outingId, categories) {
    q.clearOutingItems.run(outingId);
    q.clearOutingCategories.run(outingId);
    categories.forEach((cat, ci) => {
      const catId = q.insertOutingCategory.run(outingId, cat.name, ci + 1).lastInsertRowid;
      cat.items.forEach((it, ii) => {
        q.insertOutingItem.run(outingId, catId, it.itemNumber, it.name, it.portion, it.description, it.priceCents, ii + 1);
      });
    });
  }

  function requireUnordered(outing, what) {
    if (q.outingOrderedCount.get(outing.id).n > 0) {
      throw new ServiceError(409, 'has_orders', `People have already ordered, so the menu can't be ${what}. Edit items one at a time instead.`);
    }
  }

  function category(outing, categoryId) {
    const c = q.outingCategory.get(categoryId, outing.id);
    if (!c) throw new ServiceError(404, 'not_found', 'That category is not on this menu.');
    return c;
  }

  function item(outing, itemId) {
    const it = q.outingItem.get(itemId, outing.id);
    if (!it) throw new ServiceError(404, 'not_found', 'That item is not on this menu.');
    return it;
  }

  /** Swaps an entry with its neighbour in `rows` (ordered), renumbering so ties can't stick. */
  function move(rows, id, direction, setOrder) {
    const i = rows.findIndex((r) => r.id === id);
    const j = direction === 'up' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= rows.length) return false;
    [rows[i], rows[j]] = [rows[j], rows[i]];
    rows.forEach((r, k) => setOrder(k + 1, r.id));
    return true;
  }

  const editTx = (fn) => (outing, ...args) =>
    db.transaction(() => {
      const result = fn(outing, ...args);
      q.bumpVersion.run(outing.id);
      return result;
    })();

  return {
    // --- Saved menus -------------------------------------------------------------

    listRestaurants() {
      return q.restaurants.all().map((r) => ({
        id: r.id,
        name: r.name,
        itemCount: r.item_count,
        menuUpdatedAt: r.menu_updated_at,
        outingCount: r.outing_count,
      }));
    },

    restaurantMenu(restaurantId) {
      const restaurant = q.restaurant.get(restaurantId);
      if (!restaurant) throw new ServiceError(404, 'not_found', 'That restaurant no longer exists.');
      const menu = q.menuFor.get(restaurantId);
      const categories = menu
        ? nest(q.menuCategories.all(menu.id), q.menuItems.all(menu.id), 'category_id', itemOut)
        : [];
      return { restaurant, categories: categories.filter((c) => c.items.length) };
    },

    /** Replaces a restaurant's saved menu. Existing outings keep their own copies. */
    replaceRestaurantMenu(restaurantId, parsed) {
      if (!q.restaurant.get(restaurantId)) throw new ServiceError(404, 'not_found', 'That restaurant no longer exists.');
      db.transaction(() => {
        const menuId = q.menuFor.get(restaurantId)?.id ?? Number(q.insertMenu.run(restaurantId).lastInsertRowid);
        writeSavedMenu(menuId, parsed.categories);
      })();
    },

    /** Deletes a saved restaurant and its menu. Past outings keep their names and menus. */
    deleteRestaurant(restaurantId) {
      if (q.deleteRestaurant.run(restaurantId).changes === 0) {
        throw new ServiceError(404, 'not_found', 'That restaurant no longer exists.');
      }
    },

    // --- Used inside the create-outing transaction ----------------------------------

    /**
     * For a pasted menu on a new outing: saves it as the restaurant's menu, unless
     * the restaurant already has one (then the host should pick it from the list).
     * Returns the menu id.
     */
    saveMenuForNewOuting(restaurant, parsed) {
      const existing = q.menuFor.get(restaurant.id);
      if (existing && q.menuItemCount.get(existing.id).n > 0) {
        throw new ValidationError(
          'menuText',
          `${restaurant.name} already has a saved menu. Pick it from the list instead of pasting one.`,
        );
      }
      const menuId = existing?.id ?? Number(q.insertMenu.run(restaurant.id).lastInsertRowid);
      writeSavedMenu(menuId, parsed.categories);
      return menuId;
    },

    menuIdFor(restaurantId) {
      return q.menuFor.get(restaurantId)?.id ?? null;
    },

    /** Copies a saved menu into a new outing. Call inside the outing's transaction. */
    snapshot(outingId, menuId) {
      if (menuId == null) return;
      for (const cat of q.menuCategories.all(menuId)) {
        const oc = q.snapshotCategories.run(outingId, cat.id).lastInsertRowid;
        q.snapshotItems.run(outingId, oc, cat.id, menuId);
      }
      // Drop categories that ended up empty (every item inactive).
      db.prepare(
        `DELETE FROM outing_categories WHERE outing_id = ? AND id NOT IN
           (SELECT outing_category_id FROM outing_items WHERE outing_id = ?)`,
      ).run(outingId, outingId);
    },

    // --- An outing's own copy ---------------------------------------------------------

    outingMenu(outing) {
      const categories = nest(q.outingCategories.all(outing.id), q.outingItems.all(outing.id), 'outing_category_id', (r) => ({
        ...itemOut(r),
        isAvailable: r.is_available === 1,
      }));
      return { version: outing.version, categories };
    },

    /** Replaces the outing's menu with a pasted one; only before anyone has ordered. */
    importIntoOuting: editTx((outing, parsed) => {
      requireUnordered(outing, 'replaced');
      writeOutingMenu(outing.id, parsed.categories);
    }),

    addCategory: editTx((outing, name) => {
      const id = q.insertOutingCategory.run(outing.id, name, q.nextCategoryOrder.get(outing.id).n).lastInsertRowid;
      return { id: Number(id) };
    }),

    renameCategory: editTx((outing, categoryId, name) => {
      category(outing, categoryId);
      q.renameCategory.run(name, categoryId, outing.id);
    }),

    moveCategory: editTx((outing, categoryId, direction) => {
      category(outing, categoryId);
      const rows = q.outingCategories.all(outing.id);
      move(rows, categoryId, direction, (order, id) => q.setCategoryOrder.run(order, id, outing.id));
    }),

    deleteCategory: editTx((outing, categoryId) => {
      category(outing, categoryId);
      if (q.categoryItemCount.get(categoryId, outing.id).n > 0) {
        throw new ServiceError(409, 'not_empty', 'Delete or move the items in this category first.');
      }
      q.deleteCategory.run(categoryId, outing.id);
    }),

    addItem: editTx((outing, categoryId, fields) => {
      category(outing, categoryId);
      const order = q.nextItemOrder.get(categoryId, outing.id).n;
      const id = q.insertOutingItem.run(
        outing.id,
        categoryId,
        fields.itemNumber ?? null,
        fields.name,
        fields.portion ?? null,
        fields.description ?? null,
        fields.priceCents ?? null,
        order,
      ).lastInsertRowid;
      return { id: Number(id) };
    }),

    /** `fields` holds only what changes; the rest is kept. */
    updateItem: editTx((outing, itemId, fields) => {
      const it = item(outing, itemId);
      const pick = (key, column) => (key in fields ? fields[key] : it[column]);
      q.updateItem.run(
        pick('itemNumber', 'item_number'),
        pick('name', 'name'),
        pick('portion', 'portion'),
        pick('description', 'description'),
        pick('priceCents', 'price_cents'),
        'isAvailable' in fields ? (fields.isAvailable ? 1 : 0) : it.is_available,
        itemId,
        outing.id,
      );
    }),

    moveItem: editTx((outing, itemId, direction) => {
      const it = item(outing, itemId);
      const rows = q.itemsInCategory.all(it.outing_category_id, outing.id);
      move(rows, itemId, direction, (order, id) => q.setItemOrder.run(order, id, outing.id));
    }),

    deleteItem: editTx((outing, itemId) => {
      item(outing, itemId);
      try {
        q.deleteItem.run(itemId, outing.id);
      } catch (err) {
        if (err?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
          throw new ServiceError(409, 'ordered', 'Someone has ordered this item. Mark it sold out instead.');
        }
        throw err;
      }
    }),
  };
}
