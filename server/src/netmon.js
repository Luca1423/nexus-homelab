import dns from 'node:dns/promises';
import snmp from 'net-snmp';
import { db, getSetting, ALERT_DEFAULTS } from './db.js';
import { HttpError } from './util.js';
import { alert, checkPing } from './monitor.js';
import { moduleJob } from './modules.js';

// ---------- SNMP helpers ----------

const SYS = {
  descr: '1.3.6.1.2.1.1.1.0',
  objectId: '1.3.6.1.2.1.1.2.0',
  uptime: '1.3.6.1.2.1.1.3.0',
  contact: '1.3.6.1.2.1.1.4.0',
  name: '1.3.6.1.2.1.1.5.0',
  location: '1.3.6.1.2.1.1.6.0',
};
const IF_TABLE = '1.3.6.1.2.1.2.2';
const IFX_TABLE = '1.3.6.1.2.1.31.1.1';
const HR_PROCESSOR_LOAD = '1.3.6.1.2.1.25.3.3.1.2';
const HR_STORAGE = '1.3.6.1.2.1.25.2.3';
const HR_STORAGE_RAM = '1.3.6.1.2.1.25.2.1.2';

function session(host, community, version, { timeout = 2000, retries = 1 } = {}) {
  const s = snmp.createSession(host, community || 'public', {
    version: version === '1' ? snmp.Version1 : snmp.Version2c,
    timeout,
    retries,
  });
  // net-snmp emits "error" for a reply it can't parse; without a listener that would end the whole process
  // (one odd device during a network scan was enough). The request then simply times out.
  s.on('error', () => {});
  return s;
}

const str = (v) => (Buffer.isBuffer(v) ? v.toString('utf8').replace(/\0+$/, '').trim() : v === undefined || v === null ? null : String(v));
// Counter64 arrives as a big-endian Buffer
const num = (v) => {
  if (Buffer.isBuffer(v)) {
    let n = 0n;
    for (const b of v) n = (n << 8n) | BigInt(b);
    return Number(n);
  }
  return typeof v === 'number' ? v : v === undefined || v === null ? null : Number(v);
};
const mac = (v) => (Buffer.isBuffer(v) && v.length === 6 ? [...v].map((b) => b.toString(16).padStart(2, '0')).join(':') : null);

function get(s, oids) {
  return new Promise((resolve, reject) => {
    s.get(oids, (err, vbs) => {
      if (err) return reject(err);
      const out = {};
      vbs.forEach((vb, i) => { out[oids[i]] = snmp.isVarbindError(vb) ? null : vb.value; });
      resolve(out);
    });
  });
}

function table(s, oid) {
  return new Promise((resolve) => {
    s.table(oid, 20, (err, rows) => resolve(err ? {} : rows));
  });
}

function walk(s, oid) {
  return new Promise((resolve) => {
    const out = [];
    s.subtree(oid, 20, (vbs) => { for (const vb of vbs) if (!snmp.isVarbindError(vb)) out.push(vb.value); }, () => resolve(out));
  });
}

async function systemInfo(s) {
  const r = await get(s, Object.values(SYS));
  return {
    name: str(r[SYS.name]),
    descr: str(r[SYS.descr]),
    objectId: r[SYS.objectId] ? String(r[SYS.objectId]) : null,
    uptime: num(r[SYS.uptime]),
    contact: str(r[SYS.contact]),
    location: str(r[SYS.location]),
  };
}

const STATUS = { 1: 'up', 2: 'down', 3: 'testing', 5: 'dormant', 6: 'notPresent', 7: 'lowerLayerDown' };

// interface list with traffic rates computed against the previous poll
async function interfaces(s, previous, now) {
  const [base, ext] = await Promise.all([table(s, IF_TABLE), table(s, IFX_TABLE)]);
  const prev = new Map((previous?.ports || []).map((p) => [p.index, p]));
  const dt = previous?.ts ? (now - previous.ts) / 1000 : 0;
  const rate = (cur, old) => (dt > 0 && cur !== null && old !== null && old !== undefined && cur >= old ? Math.round(((cur - old) * 8) / dt) : null);

  return Object.entries(base).map(([idx, row]) => {
    const x = ext[idx] || {};
    const index = Number(idx);
    const inOctets = num(x[6]) ?? num(row[10]);
    const outOctets = num(x[10]) ?? num(row[16]);
    const highSpeed = num(x[15]);
    const p = prev.get(index);
    return {
      index,
      name: str(x[1]) || str(row[2]) || `if${index}`,
      descr: str(row[2]),
      alias: str(x[18]) || null,
      type: num(row[3]),
      mac: mac(row[6]),
      speed: highSpeed ? highSpeed * 1e6 : num(row[5]),
      admin: STATUS[num(row[7])] || 'unknown',
      oper: STATUS[num(row[8])] || 'unknown',
      lastChange: num(row[9]),
      inOctets,
      outOctets,
      inErrors: num(row[14]),
      outErrors: num(row[20]),
      inRate: rate(inOctets, p?.inOctets),
      outRate: rate(outOctets, p?.outOctets),
    };
  }).sort((a, b) => a.index - b.index);
}

// CPU and RAM from HOST-RESOURCES-MIB; many switches and all Linux hosts support it
async function resources(s) {
  const [loads, storage] = await Promise.all([walk(s, HR_PROCESSOR_LOAD), table(s, HR_STORAGE)]);
  const cpu = loads.length ? Math.round(loads.map(num).reduce((a, b) => a + b, 0) / loads.length) : null;
  const ram = Object.values(storage).find((r) => String(r[2]) === HR_STORAGE_RAM);
  const unit = ram ? num(ram[4]) : 0;
  return {
    cpu,
    memTotal: ram && unit ? num(ram[5]) * unit : null,
    memUsed: ram && unit ? num(ram[6]) * unit : null,
  };
}

export async function pollSnmp(host, community, version, previous) {
  const s = session(host, community, version);
  const t0 = Date.now();
  try {
    const system = await systemInfo(s);
    const latency = Date.now() - t0;
    const now = Date.now();
    const [ports, res] = await Promise.all([interfaces(s, previous, now), resources(s).catch(() => ({}))]);
    return { latency, system: { ...system, ...res }, ports: { ts: now, ports } };
  } finally {
    s.close();
  }
}

// ethernetCsmacd, fastEther, gigabitEthernet, ieee80211 – the ports people actually plug things into
const PHYSICAL = new Set([6, 62, 117, 71]);

function recordTraffic(deviceId, { ts, ports }) {
  const insert = db.prepare('INSERT INTO net_traffic (device_id, ts, port, in_rate, out_rate) VALUES (?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (const p of ports) {
      if (PHYSICAL.has(p.type) && p.oper === 'up' && p.inRate !== null && p.outRate !== null) insert.run(deviceId, ts, p.index, p.inRate, p.outRate);
    }
  })();
}

// ---------- Device checks ----------

const CHECK_INTERVAL = 60 * 1000;
const failures = new Map();

function alertsOn() {
  return getSetting('alerts', ALERT_DEFAULTS).deviceDown !== false;
}

function parse(json) {
  try { return json ? JSON.parse(json) : null; } catch { return null; }
}

export async function checkNetDevice(d) {
  const host = (d.ip || d.hostname || '').trim();
  if (!host || !d.monitor || d.monitor === 'none') return;
  let ok = true;
  let latency = null;
  let error = null;
  let degraded = false;
  const patch = {};

  if (d.monitor === 'snmp') {
    try {
      const r = await pollSnmp(host, d.snmp_community, d.snmp_version, parse(d.snmp_ports));
      latency = r.latency;
      patch.snmp_info = JSON.stringify(r.system);
      patch.snmp_ports = JSON.stringify(r.ports);
      recordTraffic(d.id, r.ports);
    } catch (e) {
      error = `SNMP: ${e.message || e}`;
      // still reachable by ping means the device is up but SNMP is misconfigured
      try {
        latency = await checkPing(host);
        degraded = true;
      } catch {
        ok = false;
      }
    }
  } else {
    try {
      latency = await checkPing(host);
    } catch (e) {
      ok = false;
      error = e.message;
    }
  }

  let status = degraded ? 'warn' : 'up';
  if (!ok) {
    const n = (failures.get(d.id) || 0) + 1;
    failures.set(d.id, n);
    status = n >= 2 || d.status !== 'up' ? 'down' : d.status;
  } else {
    failures.set(d.id, 0);
  }

  const now = Date.now();
  const changed = status !== d.status;
  const sets = ['status = @status', 'latency = @latency', 'last_check = @now', 'last_error = @error'];
  if (changed) sets.push('last_change = @now');
  for (const k of Object.keys(patch)) sets.push(`${k} = @${k}`);
  db.prepare(`UPDATE net_devices SET ${sets.join(', ')} WHERE id = @id`).run({ status, latency, now, error, id: d.id, ...patch });

  const wasKnown = d.status && d.status !== 'unknown';
  if (changed && wasKnown && d.notify !== 0 && alertsOn()) {
    const name = d.hostname || host;
    if (status === 'down') alert('error', 'Netzwerk', `"${name}" ist nicht erreichbar`);
    else if (d.status === 'down') alert('ok', 'Netzwerk', `"${name}" ist wieder erreichbar`);
  }
}

async function pool(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item).catch(() => {});
    }
  });
  await Promise.all(workers);
}

let checking = false;
export async function checkAllNetDevices() {
  if (checking) return;
  checking = true;
  try {
    const list = db.prepare("SELECT * FROM net_devices WHERE monitor IN ('ping', 'snmp')").all();
    await pool(list, 16, checkNetDevice);
  } finally {
    checking = false;
  }
}

export function startNetMonitor() {
  const run = moduleJob('network', () => checkAllNetDevices().catch(console.error));
  setTimeout(run, 5000);
  setInterval(run, CHECK_INTERVAL);
}

// ---------- Network scan ----------

function ipToInt(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}
const intToIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export function hostsOf(cidr) {
  const m = /^(\d+\.\d+\.\d+\.\d+)(?:\/(\d+))?$/.exec(String(cidr || '').trim());
  if (!m) throw new HttpError(400, 'Bitte ein Netz im Format 192.168.1.0/24 angeben');
  const bits = m[2] === undefined ? 32 : Number(m[2]);
  const base = ipToInt(m[1]);
  if (base === null || bits > 32) throw new HttpError(400, 'Ungültiges Netz');
  if (bits < 22) throw new HttpError(400, 'Das Netz ist zu groß. Maximal /22 (1024 Adressen) auf einmal.');
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  const net = (base & mask) >>> 0;
  const size = 2 ** (32 - bits);
  if (size <= 2) return Array.from({ length: size }, (_, i) => intToIp(net + i));
  return Array.from({ length: size - 2 }, (_, i) => intToIp(net + 1 + i));
}

// rough device type from what SNMP tells us
function guessKind(sys) {
  const t = `${sys?.descr || ''} ${sys?.name || ''}`;
  if (/pfsense|opnsense|fortigate|sophos|firewall/i.test(t)) return 'Firewall';
  if (/\bUSW|switch|catalyst|procurve|aruba.*(?:switch|cx)|\bGS\d{3}|TL-SG|CRS\d|\bSG\d{3}/i.test(t)) return 'Switch';
  if (/\bUAP|\bU6|\bU7|access ?point|\bAP\b/i.test(t)) return 'Access Point';
  if (/routeros|mikrotik|edgeos|edgerouter|\bUDM|\bUXG|\bUSG|fritz|router|gateway/i.test(t)) return 'Router';
  if (/laserjet|printer|brother|epson|canon|kyocera|lexmark/i.test(t)) return 'Drucker';
  if (/synology|diskstation|qnap|truenas|freenas|unraid|\bnas\b/i.test(t)) return 'NAS';
  if (/proxmox|pve/i.test(t)) return 'Server';
  if (/linux/i.test(t)) return 'Server';
  if (/windows/i.test(t)) return 'Client';
  return null;
}

async function probeSnmp(ip, community, version) {
  const s = session(ip, community, version, { timeout: 1200, retries: 0 });
  try {
    return await systemInfo(s);
  } catch {
    return null;
  } finally {
    s.close();
  }
}

async function reverse(ip) {
  try {
    const names = await Promise.race([dns.reverse(ip), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1500))]);
    return names[0] || null;
  } catch {
    return null;
  }
}

let scan = null;

export function scanStatus() {
  if (!scan) return null;
  const { id, cidr, total, scanned, done, started, results, error } = scan;
  return { id, cidr, total, scanned, done, started, error, results: [...results].sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip)) };
}

export function startScan({ cidr, community, version, useSnmp = true }) {
  if (scan && !scan.done) throw new HttpError(409, 'Es läuft bereits ein Scan');
  const hosts = hostsOf(cidr);
  const known = new Map(db.prepare('SELECT id, hostname, ip FROM net_devices WHERE ip IS NOT NULL').all().map((d) => [d.ip.trim(), d]));
  const current = {
    id: Date.now(), cidr, total: hosts.length, scanned: 0, done: false, started: Date.now(), results: [], error: null,
  };
  scan = current;

  pool(hosts, 48, async (ip) => {
    const [ping, sys] = await Promise.all([
      checkPing(ip, 1).then((ms) => ms, () => null),
      useSnmp ? probeSnmp(ip, community, version) : Promise.resolve(null),
    ]);
    if (ping !== null || sys) {
      const existing = known.get(ip);
      current.results.push({
        ip,
        ping,
        snmp: sys,
        dns: await reverse(ip),
        kind: guessKind(sys),
        existing: existing ? { id: existing.id, hostname: existing.hostname } : null,
      });
    }
    current.scanned += 1;
  }).catch((e) => { current.error = e.message; })
    .finally(() => { current.done = true; });

  return scanStatus();
}
