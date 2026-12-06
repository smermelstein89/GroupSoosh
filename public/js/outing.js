// Shared by the outing screens: loads "who am I in this outing" or shows why not.

import { api, ApiError, pageMessage, rememberOuting } from './lib.js';

/**
 * Returns { outing, me } or null after showing a message in `main`.
 * Also keeps this outing in the browser's "My outings" list.
 */
export async function loadMembership(main, publicId) {
  try {
    const data = await api(`/api/outings/${encodeURIComponent(publicId)}`);
    rememberOuting({
      publicId: data.outing.publicId,
      name: data.outing.name,
      restaurantName: data.outing.restaurantName,
      role: data.me.isHost ? 'host' : 'guest',
      ...(data.me.hostUrl ? { hostUrl: data.me.hostUrl } : {}),
    });
    document.title = `${data.outing.name} · GroupSoosh`;
    return data;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      pageMessage(main, 'Outing not found', 'This link doesn’t match any outing.', { href: '/', label: 'Home' });
    } else if (err instanceof ApiError && err.status === 401) {
      pageMessage(
        main,
        'You’re not in this outing on this browser',
        'Join with the room code, open your rejoin link, or ask the host to send you a new one.',
        { href: '/', label: 'Enter a room code' },
      );
    } else {
      pageMessage(main, 'Something went wrong', err.message, { href: location.pathname, label: 'Try again' });
    }
    return null;
  }
}
