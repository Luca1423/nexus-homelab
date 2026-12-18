export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Express 4 does not forward rejected promises to the error handler on its own.
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function toDb(value) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === '' || value === undefined) return null;
  return value;
}

// shared input helpers for the route modules
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDate = (v) => DATE_RE.test(String(v || '')) && !Number.isNaN(Date.parse(v));
// a request value as a key of a fixed lookup table: only the table's own keys count, so "constructor" or
// "__proto__" don't reach Object.prototype
export const ownKey = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);
// local calendar day (YYYY-MM-DD), not the UTC one
export const isoDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// trimmed, capped string or null
export const text = (v, max = 200) => {
  const s = String(v ?? '').trim().slice(0, max);
  return s || null;
};
// optional date field: null when empty, 400 when malformed
export const optDate = (v, label) => {
  if (v === '' || v == null) return null;
  if (!isDate(v)) throw new HttpError(400, `${label} ist ungültig`);
  return v;
};

// GET ?u=<image url> fetched through the portal, so the browser may read the pixels (accent color);
// only hosts matching `hosts` are allowed
export const imageProxy = (hosts) => ah(async (req, res) => {
  const u = String(req.query.u || '');
  if (!hosts.test(u)) return res.status(400).json({ error: 'Ungültige Bildadresse' });
  const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(10000) }).catch(() => null);
  const type = r?.headers.get('content-type') || '';
  if (!r?.ok || !type.startsWith('image/')) return res.status(502).json({ error: 'Bild nicht erreichbar' });
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 5 * 1024 * 1024) return res.status(502).json({ error: 'Bild zu groß' });
  res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=604800' }).send(buf);
});
