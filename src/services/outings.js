/**
 * Outings and joining (M2), with the menu snapshot (M3): business rules and transactions.
 * Routes call these; nothing here knows about HTTP except the error statuses.
 */

import {
  newRoomCode,
  newToken,
  newPublicId,
  hashToken,
  hostParticipantToken,
} from '../tokens.js';
import { ValidationError } from '../validate.js';

export class ServiceError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const isUniqueViolation = (err, indexOrColumn) =>
  err?.code === 'SQLITE_CONSTRAINT_UNIQUE' && err.message.includes(indexOrColumn);

export function createOutingService(db, { menus }) {
  const q = {
    restaurantById: db.prepare('SELECT id, name FROM restaurants WHERE id = ?'),
    restaurantByName: db.prepare('SELECT id, name FROM restaurants WHERE name = ? COLLATE NOCASE'),
    insertRestaurant: db.prepare('INSERT INTO restaurants (name) VALUES (?)'),
    insertOuting: db.prepare(
      `INSERT INTO outings (public_id, room_code, name, restaurant_id, restaurant_name, source_menu_id, host_token_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ),
    insertRound: db.prepare('INSERT INTO rounds (outing_id, number) VALUES (?, 1)'),
    insertParticipant: db.prepare(
      'INSERT INTO participants (outing_id, display_name, token_hash, is_host, added_by_host) VALUES (?, ?, ?, ?, ?)',
    ),
    outingByPublicId: db.prepare('SELECT * FROM outings WHERE public_id = ?'),
    outingById: db.prepare('SELECT * FROM outings WHERE id = ?'),
    activeOutingByRoomCode: db.prepare("SELECT * FROM outings WHERE room_code = ? AND status = 'active'"),
    outingByHostHash: db.prepare('SELECT * FROM outings WHERE host_token_hash = ?'),
    participantByHash: db.prepare(
      'SELECT * FROM participants WHERE token_hash = ? AND removed_at IS NULL',
    ),
    participantInOuting: db.prepare(
      'SELECT * FROM participants WHERE id = ? AND outing_id = ? AND removed_at IS NULL',
    ),
    participants: db.prepare(
      `SELECT id, display_name, is_host, added_by_host, joined_at FROM participants
       WHERE outing_id = ? AND removed_at IS NULL ORDER BY is_host DESC, joined_at, id`,
    ),
    setParticipantHash: db.prepare('UPDATE participants SET token_hash = ? WHERE id = ? AND outing_id = ?'),
    bumpVersion: db.prepare('UPDATE outings SET version = version + 1 WHERE id = ?'),
  };

  /** Saved restaurant by id, or by name (reusing an existing one with the same name). */
  function resolveRestaurant({ restaurantId, restaurantName }) {
    if (restaurantId != null) {
      const r = q.restaurantById.get(restaurantId);
      if (!r) throw new ValidationError('restaurantId', 'That restaurant no longer exists.');
      return r;
    }
    const existing = q.restaurantByName.get(restaurantName);
    if (existing) return existing;
    const id = q.insertRestaurant.run(restaurantName).lastInsertRowid;
    return { id: Number(id), name: restaurantName };
  }

  const createTx = db.transaction(({ name, restaurant, hostName, roomCode, publicId, hostToken, menu }) => {
    // A pasted menu becomes the restaurant's saved menu; otherwise use the saved one (if any).
    const menuId = menu ? menus.saveMenuForNewOuting(restaurant, menu) : menus.menuIdFor(restaurant.id);
    const outingId = q.insertOuting.run(
      publicId,
      roomCode,
      name,
      restaurant.id,
      restaurant.name,
      menuId,
      hashToken(hostToken),
    ).lastInsertRowid;
    // Freeze the menu into the outing (plan, section 4): later edits to the saved menu don't reach it.
    menus.snapshot(outingId, menuId);
    q.insertRound.run(outingId);
    // Decision D2: the host is also a participant who orders.
    q.insertParticipant.run(outingId, hostName, hashToken(hostParticipantToken(hostToken)), 1, 0);
    return outingId;
  });

  function addParticipant(outing, displayName, { addedByHost }) {
    if (outing.status !== 'active') {
      throw new ServiceError(409, 'outing_closed', 'This outing has finished.');
    }
    const token = newToken();
    try {
      const participantId = db.transaction(() => {
        const id = q.insertParticipant.run(outing.id, displayName, hashToken(token), 0, addedByHost ? 1 : 0).lastInsertRowid;
        q.bumpVersion.run(outing.id);
        return Number(id);
      })();
      return { participantId, token };
    } catch (err) {
      if (isUniqueViolation(err, 'display_name')) {
        throw new ServiceError(
          409,
          'name_taken',
          addedByHost
            ? 'Someone here already has that name. Add a last initial to tell them apart.'
            : 'Someone here already has that name. Rejoining? Use your rejoin link or ask the host.',
        );
      }
      throw err;
    }
  }

  return {
    /**
     * Creates the outing, round 1 and the host's participant row in one transaction.
     * Returns the secrets once; only their hashes are stored.
     */
    createOuting({ name, restaurantId, restaurantName, hostName, menu = null }) {
      for (let attempt = 0; attempt < 10; attempt++) {
        const hostToken = newToken();
        const roomCode = newRoomCode();
        const publicId = newPublicId();
        try {
          const outing = db.transaction(() => {
            const restaurant = resolveRestaurant({ restaurantId, restaurantName });
            createTx({ name, restaurant, hostName, roomCode, publicId, hostToken, menu });
            return { publicId, roomCode, name, restaurantName: restaurant.name };
          })();
          return {
            ...outing,
            hostToken,
            participantToken: hostParticipantToken(hostToken),
          };
        } catch (err) {
          // A room code clash with another active outing: try a new code.
          if (isUniqueViolation(err, 'room_code') || isUniqueViolation(err, 'public_id')) continue;
          throw err;
        }
      }
      throw new ServiceError(503, 'busy', 'Could not create a room code. Please try again.');
    },

    findOuting(publicId) {
      return q.outingByPublicId.get(publicId) ?? null;
    },

    findOutingById(id) {
      return q.outingById.get(id) ?? null;
    },

    findJoinableOuting(roomCode) {
      return q.activeOutingByRoomCode.get(roomCode) ?? null;
    },

    findOutingByHostToken(hostToken) {
      return q.outingByHostHash.get(hashToken(hostToken)) ?? null;
    },

    findParticipantByToken(token) {
      return q.participantByHash.get(hashToken(token)) ?? null;
    },

    /** Adds a participant. Exact duplicate names (ignoring case) are refused (decision D3). */
    join(outing, displayName) {
      return addParticipant(outing, displayName, { addedByHost: false });
    },

    /**
     * The host adds someone without a phone (M5) and orders for them. They get
     * a token like anyone else, but it is never shown: if they later want to
     * order themselves, the host makes them a rejoin link.
     */
    addWithoutPhone(outing, displayName) {
      const { participantId } = addParticipant(outing, displayName, { addedByHost: true });
      return { participantId, displayName };
    },

    /** A current participant of this outing, or a 404. */
    participantInOuting(outing, participantId) {
      const p = Number.isSafeInteger(participantId) ? q.participantInOuting.get(participantId, outing.id) : null;
      if (!p) throw new ServiceError(404, 'not_found', 'That person is not in this outing.');
      return p;
    },

    listParticipants(outing) {
      return q.participants.all(outing.id).map((p) => ({
        id: p.id,
        displayName: p.display_name,
        isHost: p.is_host === 1,
        addedByHost: p.added_by_host === 1,
        joinedAt: p.joined_at,
        // The routes add 'submitted' from the order service.
        status: 'joined',
      }));
    },

    /**
     * The host gives someone a fresh rejoin link (for a new phone or a cleared browser).
     * The old link and cookie stop working. The host's own row is excluded: the
     * host link already restores it.
     */
    newRejoinToken(outing, participantId) {
      const p = q.participantInOuting.get(participantId, outing.id);
      if (!p) throw new ServiceError(404, 'not_found', 'That person is not in this outing.');
      if (p.is_host === 1) {
        throw new ServiceError(400, 'is_host', 'Use your host link to get back in on another phone.');
      }
      const token = newToken();
      db.transaction(() => {
        q.setParticipantHash.run(hashToken(token), p.id, outing.id);
        q.bumpVersion.run(outing.id);
      })();
      return { token, displayName: p.display_name };
    },
  };
}
