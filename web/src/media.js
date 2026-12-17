// helpers shared by the Filme & Serien page and its dashboard card (kept apart so the card doesn't pull in the page)
// posters and logos come through the portal's cache (see server/src/media.js)
export const img = (p, size = 'w342') => (p ? `/api/media/img/${size}${p}` : null);
export const epLabel = (s, e) => `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
