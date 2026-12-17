import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
export const FILES_DIR = path.join(DATA_DIR, 'files');
export const IMAGES_DIR = path.join(DATA_DIR, 'images');
for (const dir of [DATA_DIR, FILES_DIR, IMAGES_DIR]) fs.mkdirSync(dir, { recursive: true });

export const db = new Database(path.join(DATA_DIR, 'homelab.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT,
  category TEXT,
  icon TEXT,
  check_type TEXT DEFAULT 'http',
  check_target TEXT,
  embed INTEGER DEFAULT 1,
  notify INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  status TEXT DEFAULT 'unknown',
  latency INTEGER,
  last_check INTEGER,
  last_change INTEGER,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS service_checks (
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  latency INTEGER
);
CREATE INDEX IF NOT EXISTS idx_service_checks ON service_checks(service_id, ts);
-- the 24-hour views and the cleanup filter by time across all services; "last failure" only needs the failures
CREATE INDEX IF NOT EXISTS idx_service_checks_ts ON service_checks(ts);
CREATE INDEX IF NOT EXISTS idx_service_checks_fail ON service_checks(service_id, ts) WHERE ok = 0;
CREATE TABLE IF NOT EXISTS docs (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  folder TEXT DEFAULT '',
  content TEXT DEFAULT '',
  created_at INTEGER,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  manufacturer TEXT,
  model TEXT,
  serial TEXT,
  purchase_date TEXT,
  price REAL,
  vendor TEXT,
  warranty_until TEXT,
  location TEXT,
  notes TEXT,
  warranty_notified INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS racks (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  units INTEGER NOT NULL DEFAULT 24,
  location TEXT,
  notes TEXT
);
CREATE TABLE IF NOT EXISTS rack_devices (
  id INTEGER PRIMARY KEY,
  rack_id INTEGER NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT DEFAULT 'server',
  position INTEGER NOT NULL,
  height INTEGER NOT NULL DEFAULT 1,
  side TEXT DEFAULT 'front',
  full_depth INTEGER DEFAULT 0,
  color TEXT,
  ip TEXT,
  ports TEXT,
  notes TEXT,
  inventory_id INTEGER REFERENCES inventory(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS subnets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  cidr TEXT NOT NULL,
  vlan INTEGER,
  gateway TEXT,
  dns TEXT,
  dhcp_range TEXT,
  notes TEXT
);
CREATE TABLE IF NOT EXISTS net_devices (
  id INTEGER PRIMARY KEY,
  hostname TEXT NOT NULL,
  ip TEXT,
  mac TEXT,
  vlan INTEGER,
  kind TEXT,
  ports TEXT,
  location TEXT,
  notes TEXT,
  inventory_id INTEGER REFERENCES inventory(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  level TEXT NOT NULL,
  source TEXT,
  message TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rack_cables (
  id INTEGER PRIMARY KEY,
  rack_id INTEGER NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
  a_device INTEGER NOT NULL REFERENCES rack_devices(id) ON DELETE CASCADE,
  a_port INTEGER NOT NULL,
  b_device INTEGER NOT NULL REFERENCES rack_devices(id) ON DELETE CASCADE,
  b_port INTEGER NOT NULL,
  color TEXT,
  label TEXT
);
`);

// Columns added after the first release; older databases get them here.
function addColumn(table, column, type) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}
addColumn('rack_devices', 'model', 'TEXT');
addColumn('rack_devices', 'port_count', 'INTEGER');
// a network device can sit on one switch port in the rack
addColumn('net_devices', 'switch_device', 'INTEGER REFERENCES rack_devices(id) ON DELETE SET NULL');
addColumn('net_devices', 'switch_port', 'INTEGER');
// monitoring by ping or SNMP; status columns are written by the poller
addColumn('net_devices', 'monitor', 'TEXT');
addColumn('net_devices', 'snmp_community', 'TEXT');
addColumn('net_devices', 'snmp_version', 'TEXT');
addColumn('net_devices', 'notify', 'INTEGER DEFAULT 1');
addColumn('net_devices', 'status', "TEXT DEFAULT 'unknown'");
addColumn('net_devices', 'latency', 'INTEGER');
addColumn('net_devices', 'last_check', 'INTEGER');
addColumn('net_devices', 'last_change', 'INTEGER');
addColumn('net_devices', 'last_error', 'TEXT');
addColumn('net_devices', 'snmp_info', 'TEXT');
addColumn('net_devices', 'snmp_ports', 'TEXT');
addColumn('inventory', 'image', 'TEXT');
// service checks: expected HTTP status, keyword in the body, maintenance mode and TLS certificate expiry
addColumn('services', 'expect_status', 'TEXT');
addColumn('services', 'keyword', 'TEXT');
addColumn('services', 'paused', 'INTEGER DEFAULT 0');
addColumn('services', 'cert_expires', 'INTEGER');
addColumn('services', 'cert_checked', 'INTEGER');
addColumn('services', 'cert_alerted', 'INTEGER DEFAULT 0');
// recurring maintenance windows as JSON, see maintenance.js
addColumn('services', 'maintenance', 'TEXT');
// two-factor login (TOTP) and session details for the security settings
addColumn('users', 'totp_secret', 'TEXT');
addColumn('users', 'totp_pending', 'TEXT');
addColumn('users', 'totp_last', 'INTEGER');
addColumn('users', 'recovery_codes', 'TEXT');
addColumn('sessions', 'created_at', 'INTEGER');
addColumn('sessions', 'last_seen', 'INTEGER');
addColumn('sessions', 'ip', 'TEXT');
addColumn('sessions', 'user_agent', 'TEXT');
// every login attempt; the lockout counts failures from here so it survives restarts
db.exec(`CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  ip TEXT,
  username TEXT,
  ok INTEGER NOT NULL,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(ts);`);

// inventory is split into boards (Hardware, Möbel, …) that are configured in the UI
db.exec(`CREATE TABLE IF NOT EXISTS inventory_boards (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  icon TEXT,
  categories TEXT,
  fields TEXT,
  custom TEXT,
  sort INTEGER DEFAULT 0
)`);
addColumn('inventory', 'board_id', 'INTEGER REFERENCES inventory_boards(id) ON DELETE SET NULL');
addColumn('inventory', 'extra', 'TEXT');

// port throughput per SNMP poll, for the traffic chart on the dashboard
db.exec(`CREATE TABLE IF NOT EXISTS net_traffic (
  device_id INTEGER NOT NULL REFERENCES net_devices(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  port INTEGER NOT NULL,
  in_rate INTEGER,
  out_rate INTEGER
);
CREATE INDEX IF NOT EXISTS idx_net_traffic ON net_traffic(device_id, port, ts);`);
// SNMP access data that several devices share; devices without a profile use their own community
db.exec(`CREATE TABLE IF NOT EXISTS snmp_profiles (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '2c',
  port INTEGER NOT NULL DEFAULT 161,
  community TEXT,
  username TEXT,
  auth_protocol TEXT,
  auth_key TEXT,
  priv_protocol TEXT,
  priv_key TEXT
)`);
addColumn('net_devices', 'snmp_profile', 'INTEGER REFERENCES snmp_profiles(id) ON DELETE SET NULL');
// own thresholds as JSON { cpu, mem, temp, toner }: missing = global value, 0 = off
addColumn('net_devices', 'limits', 'TEXT');
// names of the ports that are watched, as a JSON list
addColumn('net_devices', 'port_watch', 'TEXT');
// recurring maintenance windows as JSON, see maintenance.js
addColumn('net_devices', 'maintenance', 'TEXT');
// printers and the like: being switched off is nothing to report
addColumn('net_devices', 'may_be_off', 'INTEGER DEFAULT 0');
// what the alert logic remembers between two checks, see netalerts.js
addColumn('net_devices', 'alert_state', 'TEXT');
// the entry an alert is about, e.g. "netdevice:3"
addColumn('alerts', 'ref', 'TEXT');
// one row per device check (kept 3 days) and the 15-minute averages of it (kept 90 days), see nethistory.js
db.exec(`CREATE TABLE IF NOT EXISTS net_metrics (
  device_id INTEGER NOT NULL REFERENCES net_devices(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  latency REAL,
  cpu REAL,
  mem REAL,
  temp REAL
);
CREATE INDEX IF NOT EXISTS idx_net_metrics ON net_metrics(device_id, ts);
CREATE INDEX IF NOT EXISTS idx_net_metrics_ts ON net_metrics(ts);
CREATE TABLE IF NOT EXISTS net_metrics_15 (
  device_id INTEGER NOT NULL REFERENCES net_devices(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  n INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  latency REAL,
  cpu REAL,
  mem REAL,
  temp REAL,
  PRIMARY KEY (device_id, ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS net_traffic_15 (
  device_id INTEGER NOT NULL REFERENCES net_devices(id) ON DELETE CASCADE,
  port INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  in_rate INTEGER,
  out_rate INTEGER,
  PRIMARY KEY (device_id, port, ts)
) WITHOUT ROWID;
-- backups of Proxmox guests: last result per guest and the finished runs of the last 90 days
CREATE TABLE IF NOT EXISTS pve_backups (
  vmid INTEGER PRIMARY KEY,
  name TEXT, type TEXT, node TEXT,
  in_job INTEGER,
  first_seen INTEGER NOT NULL,
  last_ok INTEGER, last_try INTEGER, error TEXT, size INTEGER,
  ignored INTEGER DEFAULT 0, stale_told INTEGER DEFAULT 0, fail_told INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pve_backup_runs (
  upid TEXT PRIMARY KEY, node TEXT, start INTEGER, end INTEGER, status TEXT, ok TEXT, failed TEXT
);
-- disks and ZFS pools of the nodes; told = problems already reported
CREATE TABLE IF NOT EXISTS pve_disks (
  id TEXT PRIMARY KEY, node TEXT, kind TEXT, data TEXT, told TEXT, seen INTEGER, missing INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS net_neighbors (
  mac TEXT PRIMARY KEY,
  ip TEXT,
  name TEXT,
  source INTEGER REFERENCES net_devices(id) ON DELETE SET NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  ignored INTEGER NOT NULL DEFAULT 0
);`);
if (!db.prepare('SELECT COUNT(*) AS n FROM inventory_boards').get().n) {
  const { lastInsertRowid } = db.prepare('INSERT INTO inventory_boards (name, icon, categories, fields, custom, sort) VALUES (?, ?, ?, ?, ?, 0)').run(
    'Hardware', 'server',
    JSON.stringify(['Server', 'Netzwerk', 'Storage', 'Festplatte / SSD', 'RAM', 'USV / Strom', 'Kabel & Zubehör', 'Smart Home', 'Sonstiges']),
    JSON.stringify(['category', 'manufacturer', 'model', 'serial', 'location', 'purchase_date', 'price', 'vendor', 'warranty_until', 'notes', 'image']),
    '[]',
  );
  db.prepare('UPDATE inventory SET board_id = ? WHERE board_id IS NULL').run(lastInsertRowid);
}

export function getSetting(key, fallback = {}) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try {
    return { ...fallback, ...JSON.parse(row.value) };
  } catch {
    return fallback;
  }
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

export const ALERT_DEFAULTS = {
  email: false,
  ntfy: false,
  serviceDown: true,
  guestDown: true,
  proxmoxDown: true,
  deviceDown: true,
  // thresholds of network devices (0 = off) and what else is reported about them
  deviceLimits: true,
  netCpu: 90,
  netMem: 90,
  netTemp: 80,
  deviceEvents: true,
  // printers: supplies at or below netToner percent (0 = off), paper jam and other faults
  printerAlerts: true,
  netToner: 10,
  newDevices: false,
  diskThreshold: 90,
  // Proxmox: failed, missing or too old backups (days, 0 = off) and disks with errors or little life left (percent)
  backupAlerts: true,
  backupDays: 8,
  diskHealth: true,
  diskWear: 10,
  warrantyDays: 30,
  certDays: 14,
  loginAlerts: true,
  ipChange: true,
  newEpisodes: true,
  gameReleases: true,
  // weekly reminder to enter bookings in Finanzen; weekday 0 = Sunday … 6 = Saturday
  financeReminder: true,
  financeReminderDay: 6,
  financeReminderHour: 10,
  // evening push before travel days: departure, check-in, transport, open packing list
  travelReminders: true,
  travelReminderHour: 18,
};
