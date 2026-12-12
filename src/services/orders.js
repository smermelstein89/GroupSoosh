/**
 * Ordering (M4): each participant's submitted order for the current round.
 *
 * Drafts live on the phone (localStorage) and never reach the server. Submit
 * sends the whole order and replaces the previous submission in one
 * transaction: never a merge, never a partial save (plan, section 4).
 * The participant always comes from the cookie, never from the request body.
 */

import { ServiceError } from './outings.js';
import { ValidationError } from '../validate.js';

const now = () => new Date().toISOString();

export function createOrderService(db) {
  const q = {
    currentRound: db.prepare(
      "SELECT * FROM rounds WHERE outing_id = ? ORDER BY (status = 'open') DESC, number DESC LIMIT 1",
    ),
    // M6: lock, unlock, next round. All of an outing's rounds, with how much was ordered in each.
    rounds: db.prepare(
      `SELECT r.*, coalesce((
                SELECT sum(oi.quantity) FROM orders o
                  JOIN order_items oi ON oi.order_id = o.id AND oi.outing_id = o.outing_id
                  JOIN participants p ON p.id = o.participant_id AND p.outing_id = o.outing_id AND p.removed_at IS NULL
                 WHERE o.round_id = r.id AND o.outing_id = r.outing_id), 0) AS quantity
         FROM rounds r WHERE r.outing_id = ? ORDER BY r.number`,
    ),
    lockRound: db.prepare("UPDATE rounds SET status = 'locked', locked_at = ? WHERE id = ? AND outing_id = ?"),
    unlockRound: db.prepare("UPDATE rounds SET status = 'open', locked_at = NULL WHERE id = ? AND outing_id = ?"),
    insertRound: db.prepare('INSERT INTO rounds (outing_id, number, opened_at) VALUES (?, ?, ?)'),
    earlierOrders: db.prepare(
      `SELECT o.*, r.number AS round_number
         FROM orders o JOIN rounds r ON r.id = o.round_id AND r.outing_id = o.outing_id
        WHERE o.outing_id = ? AND o.participant_id = ? AND r.number < ?
        ORDER BY r.number DESC`,
    ),
    order: db.prepare('SELECT * FROM orders WHERE round_id = ? AND participant_id = ? AND outing_id = ?'),
    orderItems: db.prepare(
      `SELECT oi.outing_item_id, oi.quantity FROM order_items oi
         JOIN outing_items it ON it.id = oi.outing_item_id AND it.outing_id = oi.outing_id
         JOIN outing_categories oc ON oc.id = it.outing_category_id
        WHERE oi.order_id = ? AND oi.outing_id = ?
        ORDER BY oc.sort_order, oc.id, it.sort_order, it.id`,
    ),
    outingItem: db.prepare('SELECT id, name, is_available FROM outing_items WHERE id = ? AND outing_id = ?'),
    insertOrder: db.prepare(
      'INSERT INTO orders (outing_id, round_id, participant_id, submitted_at, edited_by_host_at) VALUES (?, ?, ?, ?, ?)',
    ),
    reviseOrder: db.prepare(
      'UPDATE orders SET revision = revision + 1, submitted_at = ?, edited_by_host_at = ? WHERE id = ? AND outing_id = ?',
    ),
    clearItems: db.prepare('DELETE FROM order_items WHERE order_id = ? AND outing_id = ?'),
    insertItem: db.prepare(
      'INSERT INTO order_items (order_id, outing_id, outing_item_id, quantity) VALUES (?, ?, ?, ?)',
    ),
    bumpVersion: db.prepare('UPDATE outings SET version = version + 1 WHERE id = ?'),
    // M5: everything the combined sheet needs, for one round.
    sheetPeople: db.prepare(
      `SELECT p.id, p.display_name, p.is_host, p.added_by_host, p.joined_at,
              o.submitted_at, o.revision, o.edited_by_host_at
         FROM participants p
         LEFT JOIN orders o ON o.participant_id = p.id AND o.outing_id = p.outing_id AND o.round_id = ?
        WHERE p.outing_id = ? AND p.removed_at IS NULL
        ORDER BY p.is_host DESC, p.joined_at, p.id`,
    ),
    sheetItems: db.prepare(
      `SELECT it.id, it.item_number, it.name, it.portion, it.is_available, oc.id AS category_id, oc.name AS category
         FROM outing_items it JOIN outing_categories oc ON oc.id = it.outing_category_id AND oc.outing_id = it.outing_id
        WHERE it.outing_id = ?
        ORDER BY oc.sort_order, oc.id, it.sort_order, it.id`,
    ),
    sheetLines: db.prepare(
      `SELECT o.participant_id, oi.outing_item_id, oi.quantity
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id AND o.outing_id = oi.outing_id
         JOIN participants p ON p.id = o.participant_id AND p.outing_id = o.outing_id AND p.removed_at IS NULL
        WHERE o.round_id = ? AND o.outing_id = ?`,
    ),
    roundStatus: db.prepare(
      `SELECT o.participant_id, o.submitted_at, o.revision,
              coalesce((SELECT sum(quantity) FROM order_items WHERE order_id = o.id AND outing_id = o.outing_id), 0) AS quantity
         FROM orders o WHERE o.round_id = ? AND o.outing_id = ?`,
    ),
  };

  const roundOut = (r) => ({ id: r.id, number: r.number, status: r.status, lockedAt: r.locked_at ?? null });

  function orderOut(order) {
    if (!order) return null;
    return {
      revision: order.revision,
      submittedAt: order.submitted_at,
      editedByHostAt: order.edited_by_host_at ?? null,
      items: q.orderItems.all(order.id, order.outing_id).map((r) => ({ itemId: r.outing_item_id, quantity: r.quantity })),
    };
  }

  /**
   * Runs a change to the latest round in a transaction. The host's page says
   * which round it was looking at; if that's no longer the latest, nothing
   * changes, so a stale tab or a double tap can't lock or skip a newer round.
   */
  function changeRound(outing, roundId, change) {
    return db.transaction(() => {
      if (outing.status !== 'active') {
        throw new ServiceError(409, 'outing_closed', 'This outing has finished.');
      }
      const round = q.currentRound.get(outing.id);
      if (!round || round.id !== roundId) {
        throw new ServiceError(409, 'round_changed', 'A newer round has started, so nothing was changed.');
      }
      if (change(round)) q.bumpVersion.run(outing.id);
      return roundOut(q.currentRound.get(outing.id));
    })();
  }

  return {
    /** Stops order changes for this round, the host's included. Locking twice is fine. */
    lockRound(outing, roundId) {
      return changeRound(outing, roundId, (round) => {
        if (round.status === 'locked') return false;
        q.lockRound.run(now(), round.id, outing.id);
        return true;
      });
    },

    /** Reopens the latest round with everyone's orders as they were. */
    unlockRound(outing, roundId) {
      return changeRound(outing, roundId, (round) => {
        if (round.status === 'open') return false;
        q.unlockRound.run(round.id, outing.id);
        return true;
      });
    },

    /** Starts the next round, empty. The current one must be locked first. */
    nextRound(outing, roundId) {
      return changeRound(outing, roundId, (round) => {
        if (round.status !== 'locked') {
          throw new ServiceError(409, 'round_open', `Lock round ${round.number} before starting the next one.`);
        }
        q.insertRound.run(outing.id, round.number + 1, now());
        return true;
      });
    },

    /** The round people are ordering in now: the open one, else the latest. */
    currentRound(outing) {
      return q.currentRound.get(outing.id) ?? null;
    },

    myOrder(outing, participant) {
      const round = q.currentRound.get(outing.id);
      return {
        round: round ? roundOut(round) : null,
        order: round ? orderOut(q.order.get(round.id, participant.id, outing.id)) : null,
        // What they ordered in rounds before this one, newest first.
        earlier: round
          ? q.earlierOrders.all(outing.id, participant.id, round.number).map((o) => ({ round: o.round_number, order: orderOut(o) }))
          : [],
      };
    },

    /**
     * Replaces this participant's order for the open round with `items`
     * ([{ itemId, quantity }], already validated for shape). An empty list
     * means "nothing this round".
     *
     * byHost: the host is changing someone else's order (M5). The same rules
     * apply; the order is marked so its owner is told.
     */
    submit(outing, participant, { roundId, items, byHost = false }) {
      return db.transaction(() => {
        if (outing.status !== 'active') {
          throw new ServiceError(409, 'outing_closed', 'This outing has finished.');
        }
        const round = q.currentRound.get(outing.id);
        if (!round || round.status !== 'open') {
          throw new ServiceError(409, 'round_locked', 'The host has locked ordering. Your last submitted order stands.');
        }
        if (roundId != null && roundId !== round.id) {
          throw new ServiceError(409, 'round_changed', 'A new round has started. Check your order and submit again.');
        }

        const existing = q.order.get(round.id, participant.id, outing.id);
        const before = new Map(
          existing ? q.orderItems.all(existing.id, outing.id).map((r) => [r.outing_item_id, r.quantity]) : [],
        );

        const soldOut = [];
        for (const { itemId, quantity } of items) {
          const item = q.outingItem.get(itemId, outing.id);
          if (!item) {
            throw new ValidationError('items', 'Some items in your order are no longer on the menu. Reload and try again.');
          }
          // A sold-out item can stay at what was already submitted, but not go up.
          if (item.is_available === 0 && quantity > (before.get(itemId) ?? 0)) soldOut.push(item.name);
        }
        if (soldOut.length) {
          const err = new ServiceError(409, 'sold_out', `Sold out: ${soldOut.join(', ')}. Remove ${soldOut.length > 1 ? 'them' : 'it'} and submit again.`);
          throw err;
        }

        const at = now();
        const editedByHostAt = byHost ? at : null;
        let orderId;
        if (existing) {
          orderId = existing.id;
          q.clearItems.run(orderId, outing.id);
          q.reviseOrder.run(at, editedByHostAt, orderId, outing.id);
        } else {
          orderId = Number(q.insertOrder.run(outing.id, round.id, participant.id, at, editedByHostAt).lastInsertRowid);
        }
        for (const { itemId, quantity } of items) q.insertItem.run(orderId, outing.id, itemId, quantity);
        q.bumpVersion.run(outing.id);

        return { round: roundOut(round), order: orderOut(q.order.get(round.id, participant.id, outing.id)) };
      })();
    },

    /**
     * The combined sheet (M5) for one round, by default the current one (M6:
     * any round, by number): every person with their status, and every menu item in menu order with its total and who ordered
     * it. Only submitted orders count; drafts never reach the server. Items
     * nobody ordered are included (total 0) so the page can show or hide them.
     */
    sheet(outing, { roundNumber = null } = {}) {
      const rounds = q.rounds.all(outing.id);
      const current = q.currentRound.get(outing.id) ?? null;
      const round = roundNumber == null ? current : rounds.find((r) => r.number === roundNumber);
      if (round === undefined) throw new ServiceError(404, 'not_found', 'There is no such round.');
      const lines = round ? q.sheetLines.all(round.id, outing.id) : [];

      const byItem = new Map();
      const byPerson = new Map();
      for (const l of lines) {
        if (!byItem.has(l.outing_item_id)) byItem.set(l.outing_item_id, {});
        byItem.get(l.outing_item_id)[l.participant_id] = l.quantity;
        byPerson.set(l.participant_id, (byPerson.get(l.participant_id) ?? 0) + l.quantity);
      }

      const people = q.sheetPeople.all(round?.id ?? null, outing.id).map((p) => ({
        id: p.id,
        displayName: p.display_name,
        isHost: p.is_host === 1,
        addedByHost: p.added_by_host === 1,
        joinedAt: p.joined_at,
        status: p.submitted_at ? 'submitted' : 'joined',
        submittedAt: p.submitted_at ?? null,
        editedByHostAt: p.edited_by_host_at ?? null,
        quantity: byPerson.get(p.id) ?? 0,
      }));

      let quantity = 0;
      let ordered = 0;
      const items = q.sheetItems.all(outing.id).map((it) => {
        const by = byItem.get(it.id) ?? {};
        const total = Object.values(by).reduce((n, x) => n + x, 0);
        quantity += total;
        if (total > 0) ordered += 1;
        return {
          id: it.id,
          categoryId: it.category_id,
          category: it.category,
          itemNumber: it.item_number,
          name: it.name,
          portion: it.portion,
          isAvailable: it.is_available === 1,
          total,
          by,
        };
      });

      return {
        version: outing.version,
        round: round ? roundOut(round) : null,
        currentRound: current ? roundOut(current) : null,
        rounds: rounds.map((r) => ({ ...roundOut(r), quantity: r.quantity })),
        people,
        items,
        summary: {
          quantity,
          orderedItems: ordered,
          people: people.length,
          submitted: people.filter((p) => p.status === 'submitted').length,
        },
      };
    },

    /** participantId -> { submittedAt, quantity } for the current round. */
    submissionStatus(outing) {
      const round = q.currentRound.get(outing.id);
      const map = new Map();
      if (!round) return map;
      for (const r of q.roundStatus.all(round.id, outing.id)) {
        map.set(r.participant_id, { submittedAt: r.submitted_at, quantity: r.quantity, revision: r.revision });
      }
      return map;
    },
  };
}
