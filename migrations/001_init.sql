-- 001_init.sql: GroupSoosh initial schema.
--
-- Two groups of tables:
--   Restaurant group: the saved, editable menu for a restaurant.
--   Outing group:     one dinner. Holds a frozen copy of the menu plus everything
--                     ordered against it, so later menu edits never change history.
--
-- Conventions:
--   * STRICT tables: SQLite rejects wrong types (e.g. 2.5 or 'abc' in an INTEGER).
--   * Times are ISO-8601 UTC text, e.g. 2026-11-28T14:51:03.120Z.
--   * Booleans are INTEGER 0/1.
--   * Outing tables carry outing_id and use composite foreign keys, so the
--     database itself refuses to mix rows from two different outings
--     (e.g. an order for an item that belongs to another dinner).

-- ---------------------------------------------------------------------------
-- Restaurant group
-- ---------------------------------------------------------------------------

CREATE TABLE restaurants (
  id          INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

-- One menu per restaurant in the MVP; the table allows lunch/dinner menus later.
CREATE TABLE menus (
  id             INTEGER PRIMARY KEY,
  restaurant_id  INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name           TEXT    NOT NULL DEFAULT 'Menu' CHECK (length(trim(name)) BETWEEN 1 AND 100),
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
CREATE INDEX menus_by_restaurant ON menus(restaurant_id);

CREATE TABLE menu_categories (
  id          INTEGER PRIMARY KEY,
  menu_id     INTEGER NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  sort_order  INTEGER NOT NULL,
  UNIQUE (id, menu_id)
) STRICT;
CREATE INDEX menu_categories_by_menu ON menu_categories(menu_id, sort_order);

CREATE TABLE menu_items (
  id           INTEGER PRIMARY KEY,
  menu_id      INTEGER NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
  category_id  INTEGER NOT NULL,
  item_number  TEXT    CHECK (item_number IS NULL OR length(item_number) BETWEEN 1 AND 10),
  name         TEXT    NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  portion      TEXT    CHECK (portion IS NULL OR length(portion) <= 40),
  description  TEXT    CHECK (description IS NULL OR length(description) <= 500),
  price_cents  INTEGER CHECK (price_cents IS NULL OR price_cents >= 0),
  sort_order   INTEGER NOT NULL,
  is_active    INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  -- The category must belong to the same menu as the item.
  FOREIGN KEY (category_id, menu_id) REFERENCES menu_categories(id, menu_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX menu_items_by_category ON menu_items(category_id, menu_id, sort_order);

-- ---------------------------------------------------------------------------
-- Outing group
-- ---------------------------------------------------------------------------

CREATE TABLE outings (
  id               INTEGER PRIMARY KEY,
  -- Random ID used in URLs; never the integer id.
  public_id        TEXT    NOT NULL UNIQUE CHECK (length(public_id) BETWEEN 8 AND 32),
  -- 6 characters, uppercase letters and digits only (the app avoids look-alikes).
  room_code        TEXT    NOT NULL CHECK (length(room_code) = 6 AND room_code NOT GLOB '*[^A-Z0-9]*'),
  name             TEXT    NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  restaurant_id    INTEGER REFERENCES restaurants(id) ON DELETE SET NULL,
  -- Copied at creation so history still reads correctly if the restaurant is renamed or deleted.
  restaurant_name  TEXT    NOT NULL CHECK (length(trim(restaurant_name)) BETWEEN 1 AND 100),
  source_menu_id   INTEGER REFERENCES menus(id) ON DELETE SET NULL,
  -- SHA-256 of the host token. The token itself is never stored.
  host_token_hash  TEXT    NOT NULL UNIQUE,
  status           TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'complete')),
  -- Goes up on every change to the outing; phones poll with it to get cheap 304s.
  version          INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at     TEXT,
  -- Expiry rules are decided in M7; NULL means no expiry yet.
  expires_at       TEXT,
  CHECK ((status = 'complete') = (completed_at IS NOT NULL))
) STRICT;
-- Room codes only need to be unique among outings that are still active.
CREATE UNIQUE INDEX outings_active_room_code ON outings(room_code) WHERE status = 'active';
CREATE INDEX outings_by_restaurant ON outings(restaurant_id);

-- Frozen copy of the menu's categories, made when the outing is created.
CREATE TABLE outing_categories (
  id          INTEGER PRIMARY KEY,
  outing_id   INTEGER NOT NULL REFERENCES outings(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  sort_order  INTEGER NOT NULL,
  UNIQUE (id, outing_id)
) STRICT;
CREATE INDEX outing_categories_by_outing ON outing_categories(outing_id, sort_order);

-- Frozen copy of the menu's items. Orders point here, never at menu_items.
CREATE TABLE outing_items (
  id                   INTEGER PRIMARY KEY,
  outing_id            INTEGER NOT NULL REFERENCES outings(id) ON DELETE CASCADE,
  outing_category_id   INTEGER NOT NULL,
  source_menu_item_id  INTEGER REFERENCES menu_items(id) ON DELETE SET NULL,
  item_number          TEXT    CHECK (item_number IS NULL OR length(item_number) BETWEEN 1 AND 10),
  name                 TEXT    NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  portion              TEXT    CHECK (portion IS NULL OR length(portion) <= 40),
  description          TEXT    CHECK (description IS NULL OR length(description) <= 500),
  price_cents          INTEGER CHECK (price_cents IS NULL OR price_cents >= 0),
  sort_order           INTEGER NOT NULL,
  -- Set to 0 when an item runs out. Ordered items are never deleted.
  is_available         INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1)),
  UNIQUE (id, outing_id),
  FOREIGN KEY (outing_category_id, outing_id) REFERENCES outing_categories(id, outing_id)
) STRICT;
CREATE INDEX outing_items_by_category ON outing_items(outing_category_id, outing_id, sort_order);
CREATE INDEX outing_items_by_outing ON outing_items(outing_id);

CREATE TABLE participants (
  id             INTEGER PRIMARY KEY,
  outing_id      INTEGER NOT NULL REFERENCES outings(id) ON DELETE CASCADE,
  display_name   TEXT    NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 30),
  -- SHA-256 of the participant token. The token itself is never stored.
  token_hash     TEXT    NOT NULL UNIQUE,
  is_host        INTEGER NOT NULL DEFAULT 0 CHECK (is_host IN (0, 1)),
  -- For someone without a phone, added by the host (later milestone).
  added_by_host  INTEGER NOT NULL DEFAULT 0 CHECK (added_by_host IN (0, 1)),
  joined_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  removed_at     TEXT,
  UNIQUE (id, outing_id)
) STRICT;
-- No two current participants in one outing with the same name, ignoring case (decision D3).
CREATE UNIQUE INDEX participants_unique_name
  ON participants(outing_id, display_name COLLATE NOCASE) WHERE removed_at IS NULL;
-- Exactly one host row per outing at most (decision D2).
CREATE UNIQUE INDEX participants_one_host ON participants(outing_id) WHERE is_host = 1;

-- Ordering waves (decision D1). Round 1 is created with the outing.
CREATE TABLE rounds (
  id          INTEGER PRIMARY KEY,
  outing_id   INTEGER NOT NULL REFERENCES outings(id) ON DELETE CASCADE,
  number      INTEGER NOT NULL CHECK (number >= 1),
  status      TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked')),
  opened_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  locked_at   TEXT,
  UNIQUE (outing_id, number),
  UNIQUE (id, outing_id),
  CHECK ((status = 'locked') = (locked_at IS NOT NULL))
) STRICT;
-- At most one open round per outing.
CREATE UNIQUE INDEX rounds_one_open ON rounds(outing_id) WHERE status = 'open';

-- One participant's latest submission for one round. Submit replaces it whole.
CREATE TABLE orders (
  id              INTEGER PRIMARY KEY,
  outing_id       INTEGER NOT NULL REFERENCES outings(id) ON DELETE CASCADE,
  round_id        INTEGER NOT NULL,
  participant_id  INTEGER NOT NULL,
  revision        INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  submitted_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (round_id, participant_id),
  UNIQUE (id, outing_id),
  FOREIGN KEY (round_id, outing_id)       REFERENCES rounds(id, outing_id)       ON DELETE CASCADE,
  FOREIGN KEY (participant_id, outing_id) REFERENCES participants(id, outing_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX orders_by_round ON orders(round_id, outing_id);
CREATE INDEX orders_by_participant ON orders(participant_id, outing_id);

-- What was ORDERED. Consumption gets its own table in a later migration
-- and is never written here.
CREATE TABLE order_items (
  order_id        INTEGER NOT NULL,
  outing_id       INTEGER NOT NULL,
  outing_item_id  INTEGER NOT NULL,
  -- Number of orders of the item's portion: 2 x "2 pieces" = 4 pieces.
  quantity        INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  note            TEXT    CHECK (note IS NULL OR length(note) <= 140),
  PRIMARY KEY (order_id, outing_item_id),
  FOREIGN KEY (order_id, outing_id) REFERENCES orders(id, outing_id) ON DELETE CASCADE,
  -- No ON DELETE action: deleting an ordered item fails, but deleting a whole outing works.
  FOREIGN KEY (outing_item_id, outing_id) REFERENCES outing_items(id, outing_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX order_items_by_item ON order_items(outing_item_id, outing_id);
