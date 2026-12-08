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
      'INSERT INTO orders (outing_id, round_id, participant_id, submitted_at) VALUES (?, ?, ?, ?)',
    ),
    reviseOrder: db.prepare(
      'UPDATE orders SET revision = revision + 1, submitted_at = ? WHERE id = ? AND outing_id = ?',
    ),
    clearItems: db.prepare('DELETE FROM order_items WHERE order_id = ? AND outing_id = ?'),
    insertItem: db.prepare(
      'INSERT INTO order_items (order_id, outing_id, outing_item_id, quantity) VALUES (?, ?, ?, ?)',
    ),
    bumpVersion: db.prepare('UPDATE outings SET version = version + 1 WHERE id = ?'),
    roundStatus: db.prepare(
      `SELECT o.participant_id, o.submitted_at, o.revision,
              coalesce((SELECT sum(quantity) FROM order_items WHERE order_id = o.id AND outing_id = o.outing_id), 0) AS quantity
         FROM orders o WHERE o.round_id = ? AND o.outing_id = ?`,
    ),
  };

  const roundOut = (r) => ({ id: r.id, number: r.number, status: r.status });

  function orderOut(order) {
    if (!order) return null;
    return {
      revision: order.revision,
      submittedAt: order.submitted_at,
      items: q.orderItems.all(order.id, order.outing_id).map((r) => ({ itemId: r.outing_item_id, quantity: r.quantity })),
    };
  }

  return {
    /** The round people are ordering in now: the open one, else the latest. */
    currentRound(outing) {
      return q.currentRound.get(outing.id) ?? null;
    },

    myOrder(outing, participant) {
      const round = q.currentRound.get(outing.id);
      return {
        round: round ? roundOut(round) : null,
        order: round ? orderOut(q.order.get(round.id, participant.id, outing.id)) : null,
      };
    },

    /**
     * Replaces this participant's order for the open round with `items`
     * ([{ itemId, quantity }], already validated for shape). An empty list
     * means "nothing this round".
     */
    submit(outing, participant, { roundId, items }) {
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
        let orderId;
        if (existing) {
          orderId = existing.id;
          q.clearItems.run(orderId, outing.id);
          q.reviseOrder.run(at, orderId, outing.id);
        } else {
          orderId = Number(q.insertOrder.run(outing.id, round.id, participant.id, at).lastInsertRowid);
        }
        for (const { itemId, quantity } of items) q.insertItem.run(orderId, outing.id, itemId, quantity);
        q.bumpVersion.run(outing.id);

        return { round: roundOut(round), order: orderOut(q.order.get(round.id, participant.id, outing.id)) };
      })();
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
