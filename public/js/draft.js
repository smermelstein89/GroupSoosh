// The private draft order (plan, section 3): kept in this browser's
// localStorage, keyed by outing, participant and round. Only Submit sends it.

const key = (publicId, participantId, roundId) => `groupsoosh.draft.${publicId}.${participantId}.${roundId}`;

/** Map itemId -> quantity, or null when there's no saved draft. */
export function loadDraft(publicId, participantId, roundId) {
  try {
    const raw = localStorage.getItem(key(publicId, participantId, roundId));
    if (!raw) return null;
    const entries = JSON.parse(raw);
    return new Map(entries.filter(([id, q]) => Number.isInteger(id) && Number.isInteger(q) && q > 0));
  } catch {
    return null;
  }
}

export function saveDraft(publicId, participantId, roundId, draft) {
  try {
    localStorage.setItem(key(publicId, participantId, roundId), JSON.stringify([...draft]));
  } catch {
    // Storage full or private mode: the draft lives only in this tab.
  }
}

export function clearDraft(publicId, participantId, roundId) {
  try {
    localStorage.removeItem(key(publicId, participantId, roundId));
  } catch {
    // ignore
  }
}

/** Submitted order items -> Map itemId -> quantity. */
export const fromOrder = (order) => new Map((order?.items ?? []).map((i) => [i.itemId, i.quantity]));

export function sameOrder(a, b) {
  if (a.size !== b.size) return false;
  for (const [id, q] of a) if (b.get(id) !== q) return false;
  return true;
}

export const totalQuantity = (draft) => [...draft.values()].reduce((n, q) => n + q, 0);
