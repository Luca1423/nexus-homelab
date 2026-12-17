import dns from 'node:dns/promises';
import net from 'node:net';
import { HttpError } from './util.js';

// Fetching pages the user pastes (shop links): only public addresses, every redirect checked again,
// size-capped. Keeps a pasted link from making the server talk to the router, Proxmox or other LAN services.
// WEBFETCH_ALLOW_PRIVATE=1 lifts the address check for local tests with a mock shop.

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function privateV4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
}

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return privateV4(ip);
  const v = String(ip).toLowerCase();
  if (v === '::' || v === '::1') return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateV4(mapped[1]);
  // ::ffff:7f00:1 and other v4-in-v6 forms, unique-local, link-local, multicast, NAT64, documentation
  return v.startsWith('::ffff:') || /^(fc|fd|fe[89ab]|ff)/.test(v) || v.startsWith('64:ff9b:') || v.startsWith('2001:db8:') || v.startsWith('::');
}

export async function publicUrl(raw) {
  let url;
  try { url = new URL(String(raw || '').trim()); } catch { throw new HttpError(400, 'Ungültige Adresse'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, 'Nur http- und https-Adressen');
  if (url.username || url.password) throw new HttpError(400, 'Adressen mit Zugangsdaten werden nicht abgerufen');
  if (process.env.WEBFETCH_ALLOW_PRIVATE === '1') return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  if (net.isIP(host)) addresses = [host];
  else {
    try { addresses = (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address); } catch { throw new HttpError(502, `${host} wurde nicht gefunden`); }
  }
  if (!addresses.length || addresses.some(isPrivateIp)) throw new HttpError(400, 'Adressen im Heimnetz werden nicht abgerufen');
  return url;
}

async function readCapped(res, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const c of res.body) {
    size += c.length;
    chunks.push(c);
    if (size >= maxBytes) break;
  }
  const buf = Buffer.concat(chunks).subarray(0, maxBytes);
  const charset = (res.headers.get('content-type') || '').match(/charset=["']?([\w-]+)/i)?.[1]?.toLowerCase();
  try { return new TextDecoder(charset && charset !== 'utf8' ? charset : 'utf-8').decode(buf); } catch { return buf.toString('utf8'); }
}

// → { html, url (after redirects), status }
export async function fetchPage(raw, { maxBytes = 3 * 1024 * 1024, timeout = 15000 } = {}) {
  let url = await publicUrl(raw);
  const signal = AbortSignal.timeout(timeout);
  for (let hop = 0; hop < 6; hop++) {
    let res;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.6' },
        redirect: 'manual', signal,
      });
    } catch (e) {
      throw new HttpError(502, e.name === 'TimeoutError' ? 'Die Seite hat nicht rechtzeitig geantwortet' : `Seite nicht erreichbar (${e.cause?.code || e.name})`);
    }
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      res.body?.cancel().catch(() => {});
      url = await publicUrl(new URL(location, url).href);
      continue;
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      throw new HttpError(502, res.status === 403 || res.status === 503 ? `Der Shop lässt keine automatischen Abrufe zu (${res.status}) – trag Titel und Preis von Hand ein` : `Die Seite antwortet mit ${res.status}`);
    }
    return { html: await readCapped(res, maxBytes), url: url.href, status: res.status };
  }
  throw new HttpError(502, 'Zu viele Weiterleitungen');
}

// → Buffer; same address checks on every redirect hop, fails when the file is bigger than maxBytes
export async function fetchBinary(raw, { maxBytes = 20 * 1024 * 1024, timeout = 30000, headers = {} } = {}) {
  let url = await publicUrl(raw);
  const signal = AbortSignal.timeout(timeout);
  for (let hop = 0; hop < 6; hop++) {
    let res;
    try {
      res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, redirect: 'manual', signal });
    } catch (e) {
      throw new HttpError(502, e.name === 'TimeoutError' ? 'Zeitüberschreitung beim Herunterladen' : `Nicht erreichbar (${e.cause?.code || e.name})`);
    }
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      res.body?.cancel().catch(() => {});
      url = await publicUrl(new URL(location, url).href);
      continue;
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      throw new HttpError(502, `Download fehlgeschlagen (${res.status})`);
    }
    if (Number(res.headers.get('content-length')) > maxBytes) {
      res.body?.cancel().catch(() => {});
      throw new HttpError(502, 'Die Datei ist zu groß');
    }
    const chunks = [];
    let size = 0;
    for await (const c of res.body) {
      size += c.length;
      if (size > maxBytes) throw new HttpError(502, 'Die Datei ist zu groß');
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }
  throw new HttpError(502, 'Zu viele Weiterleitungen');
}
