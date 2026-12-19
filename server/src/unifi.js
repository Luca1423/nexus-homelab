import { Agent, request } from 'undici';
import { db, getSetting, setSetting } from './db.js';
import { alert, alertSettings } from './monitor.js';
import { moduleJob } from './modules.js';
import { normalizeMac } from './netneigh.js';
import { HttpError, trimSlashes } from './util.js';

// UniFi Network (UDM, UCG, Cloud Key or a self-hosted controller) with an API key: which device hangs on which
// switch port or access point, for the network plan and "Neu im Netz". The classic controller API knows ports and
// radios; when the key is not accepted there, the official integration API (UniFi Network 9 and newer) still tells
// who is connected to which device, only without the port.

export const UNIFI_DEFAULTS = { url: '', apiKey: '', site: 'default', verifyTls: false, neighbors: true };
const agents = {
  strict: new Agent({ connect: { timeout: 8000 } }),
  insecure: new Agent({ connect: { timeout: 8000, rejectUnauthorized: false } }),
};
const CACHE_MS = 60000;

export const unifiConfig = () => ({ ...UNIFI_DEFAULTS, ...getSetting('unifi', {}) });
export const unifiReady = (c = unifiConfig()) => Boolean(c.url && c.apiKey);

class NotHere extends Error {}

async function get(c, base, path) {
  let res;
  try {
    res = await request(`${base}${path}`, {
      headers: { 'X-API-KEY': c.apiKey.trim(), accept: 'application/json' },
      dispatcher: c.verifyTls ? agents.strict : agents.insecure,
      headersTimeout: 10000,
      bodyTimeout: 20000,
    });
  } catch (e) {
    const code = e.code || e.cause?.code || e.message;
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) throw new HttpError(502, 'Das Zertifikat des Controllers ist selbstsigniert. „TLS-Zertifikat prüfen“ ausschalten.');
    throw new HttpError(502, `UniFi nicht erreichbar: ${code}`);
  }
  const text = await res.body.text();
  if (res.statusCode === 404) throw new NotHere(path);
  if (res.statusCode === 401 || res.statusCode === 403) {
    const err = new HttpError(502, `UniFi lehnt den API-Schlüssel ab (${res.statusCode}).`);
    err.denied = true;
    throw err;
  }
  if (res.statusCode >= 400) throw new HttpError(502, `UniFi-Fehler ${res.statusCode}: ${text.slice(0, 160)}`);
  try {
    return JSON.parse(text);
  } catch {
    // a login page instead of JSON: wrong address or an old controller without API keys
    throw new NotHere(path);
  }
}

const n = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const KIND = { usw: 'Switch', uap: 'Access Point', udm: 'Router', ugw: 'Router', uxg: 'Router', ucg: 'Router', udr: 'Router', uck: 'Server' };
const kindOfModel = (model, features = []) => {
  if (/^(UDM|UDR|UXG|UCG|USG|UX)/i.test(model || '')) return 'Router';
  if (features.includes('accessPoint')) return 'Access Point';
  if (features.includes('switching')) return 'Switch';
  return 'Netzwerk';
};

// ---------- classic API ----------

async function classic(c, base) {
  const site = encodeURIComponent(c.site || 'default');
  const [dev, sta] = await Promise.all([get(c, base, `/api/s/${site}/stat/device`), get(c, base, `/api/s/${site}/stat/sta`)]);
  const devices = (dev.data || []).map((d) => ({
    mac: normalizeMac(d.mac),
    ip: d.ip || null,
    name: d.name || d.model || d.mac,
    model: d.model || null,
    kind: KIND[d.type] || kindOfModel(d.model),
    online: d.state === 1,
    clients: n(d.num_sta),
    version: d.version || null,
    uplink: d.uplink?.uplink_mac ? {
      mac: normalizeMac(d.uplink.uplink_mac),
      port: n(d.uplink.uplink_remote_port),
      localPort: n(d.uplink.port_idx),
      wireless: d.uplink.type === 'wireless',
      speed: n(d.uplink.speed) ? n(d.uplink.speed) * 1e6 : null,
    } : null,
    ports: (d.port_table || []).map((p) => ({
      idx: n(p.port_idx), name: p.name || `Port ${p.port_idx}`, up: !!p.up, speed: p.up && n(p.speed) ? n(p.speed) * 1e6 : null,
      in: n(p['rx_bytes-r']) !== null ? n(p['rx_bytes-r']) * 8 : null, out: n(p['tx_bytes-r']) !== null ? n(p['tx_bytes-r']) * 8 : null,
    })),
  })).filter((d) => d.mac);
  const clients = (sta.data || []).map((x) => ({
    mac: normalizeMac(x.mac),
    ip: x.ip || x.last_ip || null,
    name: x.name || x.hostname || null,
    wired: !!x.is_wired,
    device: normalizeMac(x.is_wired ? x.sw_mac : x.ap_mac),
    port: x.is_wired ? n(x.sw_port) : null,
    essid: x.is_wired ? null : x.essid || null,
    signal: x.is_wired ? null : n(x.signal ?? x.rssi),
    vlan: n(x.vlan),
  })).filter((x) => x.mac);
  return { mode: 'classic', devices, clients };
}

// ---------- integration API ----------

async function pages(c, base, path) {
  const out = [];
  for (let offset = 0; offset < 2000; offset += 200) {
    const r = await get(c, base, `${path}${path.includes('?') ? '&' : '?'}offset=${offset}&limit=200`);
    out.push(...(r.data || []));
    if (!r.data?.length || out.length >= (r.totalCount ?? out.length)) break;
  }
  return out;
}

async function integration(c, base) {
  const sites = await pages(c, base, '/integration/v1/sites');
  const site = sites.find((s) => s.internalReference === (c.site || 'default')) || sites.find((s) => s.name === c.site) || sites[0];
  if (!site) throw new HttpError(502, 'UniFi meldet keine Site');
  const path = `/integration/v1/sites/${encodeURIComponent(site.id)}`;
  const list = await pages(c, base, `${path}/devices`);
  // the list leaves out uplink and ports; one request per device, a few at a time
  const details = [];
  for (let i = 0; i < list.length; i += 6) {
    details.push(...await Promise.all(list.slice(i, i + 6).map((d) => get(c, base, `${path}/devices/${encodeURIComponent(d.id)}`).catch(() => d))));
  }
  const macOf = new Map(details.map((d) => [d.id, normalizeMac(d.macAddress)]));
  const devices = details.map((d) => ({
    mac: normalizeMac(d.macAddress),
    ip: d.ipAddress || null,
    name: d.name || d.model || d.macAddress,
    model: d.model || null,
    kind: kindOfModel(d.model, d.features || []),
    online: d.state === 'ONLINE',
    clients: null,
    version: d.firmwareVersion || null,
    uplink: d.uplink?.deviceId && macOf.get(d.uplink.deviceId) ? { mac: macOf.get(d.uplink.deviceId), port: null, localPort: null, wireless: false, speed: null } : null,
    ports: (d.interfaces?.ports || []).map((p) => ({
      idx: n(p.idx), name: `Port ${p.idx}`, up: p.state === 'UP', speed: p.state === 'UP' && n(p.speedMbps) ? n(p.speedMbps) * 1e6 : null, in: null, out: null,
    })),
  })).filter((d) => d.mac);
  const clients = (await pages(c, base, `${path}/clients`)).filter((x) => x.type === 'WIRED' || x.type === 'WIRELESS').map((x) => ({
    mac: normalizeMac(x.macAddress),
    ip: x.ipAddress || null,
    name: x.name || null,
    wired: x.type === 'WIRED',
    device: macOf.get(x.uplinkDeviceId) || null,
    port: null,
    essid: null,
    signal: null,
    vlan: null,
  })).filter((x) => x.mac);
  return { mode: 'integration', devices, clients, site: site.name };
}

// ---------- loading ----------

// UniFi OS (UDM, UCG, Cloud Key Gen2) puts the network app under /proxy/network, a self-hosted controller does not
async function load(c) {
  const root = trimSlashes(c.url.trim()).replace(/\/proxy\/network$/, '');
  let denied = null;
  for (const base of [`${root}/proxy/network`, root]) {
    for (const way of [classic, integration]) {
      try {
        return { ...await way(c, base), base };
      } catch (e) {
        if (e instanceof NotHere) continue;
        if (e.denied) { denied = e; continue; }
        throw e;
      }
    }
  }
  throw denied || new HttpError(502, 'Unter dieser Adresse antwortet keine UniFi-Network-API. Adresse prüfen (z. B. https://192.168.1.1).');
}

let cache = { at: 0, key: '', value: null, error: null };
const cacheKey = (c) => `${c.url}|${c.site}|${c.apiKey}|${c.verifyTls}`;

export async function unifiData({ fresh = false } = {}) {
  const c = unifiConfig();
  if (!unifiReady(c)) return null;
  if (!fresh && cache.key === cacheKey(c) && Date.now() - cache.at < CACHE_MS) {
    if (cache.error) throw cache.error;
    return cache.value;
  }
  try {
    const value = { ...await load(c), at: Date.now() };
    cache = { at: Date.now(), key: cacheKey(c), value, error: null };
    return value;
  } catch (e) {
    cache = { at: Date.now(), key: cacheKey(c), value: null, error: e };
    throw e;
  }
}

export async function unifiTest(c) {
  if (!c.url || !c.apiKey) throw new HttpError(400, 'Adresse und API-Schlüssel eintragen');
  const r = await load(c);
  return {
    mode: r.mode, site: r.site || c.site, devices: r.devices.length, clients: r.clients.length,
    names: r.devices.slice(0, 6).map((d) => d.name),
  };
}

export function unifiStatus() {
  const c = unifiConfig();
  if (!unifiReady(c)) return { configured: false };
  return { configured: true, at: cache.at || null, error: cache.error?.message || null, mode: cache.value?.mode || null };
}

// ---------- for the plan ----------

export async function unifiPlan() {
  let data;
  try {
    data = await unifiData();
  } catch (e) {
    return { unifi: { error: e.message } };
  }
  if (!data) return {};
  const byMac = new Map(data.devices.map((d) => [d.mac, d]));
  const portName = (mac, idx) => {
    if (idx === null || idx === undefined) return null;
    return byMac.get(mac)?.ports.find((p) => p.idx === idx)?.name || `Port ${idx}`;
  };
  const portLive = (mac, idx) => {
    const p = byMac.get(mac)?.ports.find((x) => x.idx === idx);
    return p ? { name: p.name, up: p.up, speed: p.speed, in: p.in, out: p.out } : null;
  };
  const nodes = [];
  const links = [];
  for (const d of data.devices) {
    nodes.push({
      key: `uni:${d.mac}`, type: 'unifi', label: d.name, kind: d.kind, ip: d.ip, mac: d.mac, status: d.online ? 'up' : 'down',
      unifi: { model: d.model, clients: d.clients, version: d.version },
    });
    if (d.uplink) {
      links.push({
        a: `uni:${d.uplink.mac}`, b: `uni:${d.mac}`, kind: d.uplink.wireless ? 'wifi' : 'cable', source: 'unifi',
        a_port: portName(d.uplink.mac, d.uplink.port), b_port: portName(d.mac, d.uplink.localPort), speed: d.uplink.speed,
        a_live: portLive(d.uplink.mac, d.uplink.port),
      });
    }
  }
  for (const x of data.clients) {
    nodes.push({
      key: `cl:${x.mac}`, type: 'client', label: x.name || x.ip || x.mac, kind: 'Client', ip: x.ip, mac: x.mac, status: 'up', layer: 'client',
      unifi: { essid: x.essid, signal: x.signal, wired: x.wired },
    });
    if (x.device) {
      links.push({
        a: `uni:${x.device}`, b: `cl:${x.mac}`, kind: x.wired ? 'cable' : 'wifi', source: 'unifi',
        a_port: x.wired ? portName(x.device, x.port) : null, label: x.essid || null,
      });
    }
  }
  return { nodes, links, unifi: { mode: data.mode, at: data.at, devices: data.devices.length, clients: data.clients.length } };
}

// ---------- "Neu im Netz" ----------

const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip || '');

export async function syncUnifiNeighbors() {
  const c = unifiConfig();
  if (!unifiReady(c) || c.neighbors === false) return;
  const data = await unifiData({ fresh: true });
  const now = Date.now();
  const known = new Set(db.prepare('SELECT mac FROM net_neighbors').all().map((r) => r.mac));
  // the first round is the inventory, not news
  const first = !getSetting('unifi_synced', false);
  const fresh = [];
  db.transaction(() => {
    for (const x of data.clients) {
      if (!x.ip || !isPrivate(x.ip)) continue;
      if (!known.has(x.mac)) fresh.push(x);
      db.prepare(`INSERT INTO net_neighbors (mac, ip, name, source, first_seen, last_seen) VALUES (@mac, @ip, @name, NULL, @now, @now)
        ON CONFLICT(mac) DO UPDATE SET ip = @ip, last_seen = @now, name = COALESCE(@name, name)`).run({ mac: x.mac, ip: x.ip, name: x.name, now });
    }
  })();
  if (first) { setSetting('unifi_synced', true); return; }
  if (!fresh.length || !alertSettings().newDevices) return;
  const documented = new Set(db.prepare('SELECT LOWER(mac) AS mac FROM net_devices WHERE mac IS NOT NULL').all().map((r) => normalizeMac(r.mac)));
  for (const x of fresh) {
    if (!documented.has(x.mac)) alert('warning', 'Netzwerk', `Neues Gerät im Netz: ${x.name ? `${x.name} · ` : ''}${x.ip} (${x.mac})`);
  }
}

export function startUnifi() {
  const job = moduleJob('network', () => syncUnifiNeighbors().catch((e) => console.error('UniFi:', e.message)));
  setTimeout(job, 20000);
  setInterval(job, 5 * 60000);
}
