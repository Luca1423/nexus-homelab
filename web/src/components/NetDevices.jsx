import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity, Box, CircleHelp, Container, Cpu, HardDrive, KeyRound, Monitor, Network as NetworkIcon, Pencil, Plus, Printer,
  Router, Search, Server, ShieldCheck, Wifi, Wrench, X,
} from 'lucide-react';
import { api } from '../api.js';
import { ipInCidr, ipToNumber, relative } from '../format.js';
import { toast } from './ui.jsx';
import { InkBars } from './PrinterPanel.jsx';

export const KIND_ICONS = {
  Server, VM: Box, LXC: Container, Router, Switch: NetworkIcon, 'Access Point': Wifi, Firewall: ShieldCheck,
  NAS: HardDrive, Drucker: Printer, IoT: Cpu, Client: Monitor,
};

export const monitored = (d) => d.monitor === 'ping' || d.monitor === 'snmp';
// online, offline, switched off (allowed for this device), checking or not monitored – what the list and filters group by
export const stateOf = (d) => (!monitored(d) ? 'none' : d.status === 'up' || d.status === 'warn' ? 'up' : d.status === 'down' ? (d.may_be_off ? 'off' : 'down') : 'unknown');
export const ms = (v) => (v === null || v === undefined ? '–' : `${v < 10 ? v.toLocaleString('de-DE', { maximumFractionDigits: 1 }) : Math.round(v)} ms`);

// ---------- Ping tool ----------

function PingBars({ result }) {
  const bySeq = new Map(result.replies.map((r) => [r.seq, r]));
  const peak = Math.max(1, ...result.replies.map((r) => r.time));
  return (
    <div className="ping-bars" aria-hidden="true">
      {Array.from({ length: result.sent }, (_, i) => {
        const r = bySeq.get(i + 1);
        return r
          ? <span key={i} style={{ height: `${Math.max(18, (r.time / peak) * 100)}%` }} title={`#${i + 1}: ${ms(r.time)} · TTL ${r.ttl}`} />
          : <span key={i} className="lost" title={`#${i + 1}: keine Antwort`} />;
      })}
    </div>
  );
}

export function PingTool({ devices, onAdd, compact }) {
  const [host, setHost] = useState('');
  const [count, setCount] = useState(4);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState([]);

  const run = async (e) => {
    e?.preventDefault();
    const target = host.trim();
    if (!target) return;
    setBusy(true);
    try {
      const r = await api.post('/api/ping', { host: target, count });
      setHistory((h) => [{ ...r, key: r.ts }, ...h].slice(0, 6));
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  const known = (r) => devices.find((d) => (d.ip && d.ip.trim() === r.ip) || d.hostname === r.host || d.ip === r.host);

  return (
    <div className="card">
      <div className="card-head">
        <Activity size={17} className="faint" />
        <h2>Ping</h2>
        {!compact && <span className="faint" style={{ fontSize: 13 }}>Beliebige IP-Adresse oder Hostnamen prüfen, ohne ein Gerät anzulegen</span>}
      </div>
      <div className="card-body stack">
        <form className="ping-form" onSubmit={run}>
          <input className="mono" placeholder="192.168.1.1 oder nas.local" value={host} list="ping-hosts"
            onChange={(e) => setHost(e.target.value)} autoComplete="off" spellCheck={false} />
          <datalist id="ping-hosts">
            {devices.flatMap((d) => [d.ip, d.hostname]).filter(Boolean).map((v, i) => <option key={i} value={v} />)}
          </datalist>
          <div className="seg" role="group" aria-label="Anzahl Pings">
            {[1, 4, 10].map((n) => (
              <button type="button" key={n} className={count === n ? 'on' : ''} onClick={() => setCount(n)}>{n}×</button>
            ))}
          </div>
          <button className="btn primary" disabled={busy || !host.trim()}>
            <Activity size={15} /> {busy ? 'Pinge…' : compact ? 'Ping' : 'Ping senden'}
          </button>
        </form>

        {history.length > 0 && (
          <div className="ping-history">
            {history.map((r) => {
              const ok = r.received > 0;
              const device = known(r);
              return (
                <div key={r.key} className="ping-row">
                  <span className={`dot ${ok ? (r.loss ? 'warn' : 'up') : 'down'}`} />
                  <div className="ping-target">
                    <strong className="mono">{r.host}</strong>
                    <span className="faint">
                      {r.ip !== r.host && <span className="mono">{r.ip} · </span>}
                      {device ? device.hostname : 'unbekanntes Gerät'} · {relative(r.ts)}
                    </span>
                  </div>
                  <PingBars result={r} />
                  <div className="ping-stats">
                    {ok ? <strong>{ms(r.avg)}</strong> : <strong className="err-text">keine Antwort</strong>}
                    <span className="faint">
                      {r.received}/{r.sent} · {r.loss} % Verlust{ok && r.sent > 1 ? ` · ${ms(r.min)}–${ms(r.max)}` : ''}
                    </span>
                  </div>
                  <div className="ping-actions">
                    {!device && ok && onAdd && (
                      <button className="btn sm" onClick={() => onAdd(r)} title="Als Gerät anlegen"><Plus size={14} /> Gerät</button>
                    )}
                    <button className="btn sm icon ghost" aria-label="Entfernen"
                      onClick={() => setHistory((h) => h.filter((x) => x.key !== r.key))}><X size={14} /></button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- Device list ----------

export const percent = (v) => (v === null || v === undefined ? '–' : `${Math.round(v)} %`);
export const availability = (v) => (v === null || v === undefined ? '–' : `${v.toLocaleString('de-DE', { maximumFractionDigits: v === 100 ? 0 : v > 99 ? 2 : 1 })} %`);

export function UptimeBars({ buckets, calm }) {
  return (
    <span className={`uptime-strip ${calm ? 'calm' : ''}`} aria-hidden="true">
      {(buckets || Array.from({ length: 24 }, () => ({ n: 0, ok: 0 }))).map((b, i) => (
        <span key={i} className={!b.n ? '' : b.ok === b.n ? 'ok' : b.ok === 0 ? 'bad' : 'mixed'}
          title={`vor ${23 - i} Std: ${b.n ? `${b.ok} von ${b.n} Prüfungen erreichbar` : 'keine Daten'}`} />
      ))}
    </span>
  );
}

export function statusText(d) {
  const state = stateOf(d);
  if (state === 'none') return 'nicht überwacht';
  if (d.in_maintenance) return 'Wartung';
  if (state === 'down') return 'offline';
  if (state === 'off') return 'ausgeschaltet';
  if (state === 'unknown') return 'wird geprüft';
  return d.status === 'warn' ? 'SNMP gestört' : 'online';
}
export const dotOf = (d) => (d.in_maintenance ? 'paused' : d.status === 'warn' ? 'warn' : { up: 'up', down: 'down' }[stateOf(d)] || '');

const over = (value, limit) => (limit && value !== null && value !== undefined && value >= limit ? 'warn-text' : '');

function DeviceRow({ d, switchLabel, limits, onEdit }) {
  const Icon = KIND_ICONS[d.kind] || CircleHelp;
  const state = stateOf(d);
  const live = d.live;
  const limit = (k, key) => Number(d.limits?.[k] ?? limits[key]) || 0;
  return (
    <div className={`nl-row ${state}`}>
      <Link to={`/network/${d.id}`} className="nl-name">
        <Icon size={18} className="nl-icon" />
        <span>
          <strong>{d.hostname}</strong>
          <small>{[d.kind || 'Gerät', d.vlan != null && `VLAN ${d.vlan}`, switchLabel || d.location].filter(Boolean).join(' · ')}</small>
        </span>
      </Link>
      <span className="nl-ip mono">{d.ip || 'DHCP'}</span>
      <span className="nl-status" title={d.last_error || undefined}>
        {d.in_maintenance ? <Wrench size={13} /> : <span className={`dot ${dotOf(d)}`} />}
        <span className={`nl-state ${state === 'down' ? 'err-text' : state === 'none' || state === 'off' ? 'faint' : ''}`}>
          {statusText(d)}{state === 'down' && d.last_change ? ` ${relative(d.last_change).replace('vor', 'seit')}` : ''}
        </span>
        {state === 'up' && <span className="faint nl-ms">{ms(d.latency)}</span>}
      </span>
      <span className="nl-up">{monitored(d) && <><UptimeBars buckets={d.buckets} calm={!!d.may_be_off} /><span className="nl-num">{availability(d.uptime)}</span></>}</span>
      {d.printer ? <span className="nl-ink"><InkBars printer={d.printer} limit={limit('toner', 'netToner')} /></span> : <>
      <span className={`nl-num nl-v ${over(live?.cpu, limit('cpu', 'netCpu'))}`} data-l="CPU">{live ? percent(live.cpu) : ''}</span>
      <span className={`nl-num nl-v ${over(live?.mem, limit('mem', 'netMem'))}`} data-l="RAM">{live ? percent(live.mem) : ''}</span>
      <span className={`nl-num nl-v ${over(live?.temp, limit('temp', 'netTemp'))}`} data-l="Temp.">{live ? (live.temp === null ? '–' : `${Math.round(live.temp)} °C`) : ''}</span>
      </>}
      <button className="btn sm icon ghost nl-edit" onClick={onEdit} title="Bearbeiten" aria-label={`${d.hostname} bearbeiten`}><Pencil size={14} /></button>
    </div>
  );
}

const FILTERS = [['all', 'Alle'], ['up', 'Online'], ['down', 'Offline'], ['none', 'Nicht überwacht']];
const SORTS = { ip: 'IP-Adresse', name: 'Name', status: 'Status' };

export default function NetDevices({ devices, subnets, switchLabel, limits, onEdit, onProfiles, initialQuery }) {
  const [query, setQuery] = useState(initialQuery || '');
  const [filter, setFilter] = useState('all');
  const [kind, setKind] = useState('');
  const [sort, setSort] = useState('ip');

  const subnetOf = (ip) => subnets.find((s) => ipInCidr(ip, s.cidr));
  const counts = useMemo(() => {
    const c = { all: devices.length, up: 0, down: 0, off: 0, none: 0 };
    for (const d of devices) { const s = stateOf(d); if (s in c) c[s] += 1; }
    return c;
  }, [devices]);
  const kinds = useMemo(() => [...new Set(devices.map((d) => d.kind).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de')), [devices]);

  // filtered devices, grouped by subnet in subnet order; everything else lands in "Sonstige"
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = devices.filter((d) => (filter === 'all' || stateOf(d) === filter || (filter === 'down' && stateOf(d) === 'off'))
      && (!kind || d.kind === kind)
      && (!q || [d.hostname, d.ip, d.mac, d.kind, d.location, d.ports, d.notes].some((v) => v && String(v).toLowerCase().includes(q))));
    const rank = { down: 0, unknown: 1, up: 2, off: 3, none: 4 };
    const cmp = {
      ip: (a, b) => (ipToNumber(a.ip) ?? Infinity) - (ipToNumber(b.ip) ?? Infinity) || a.hostname.localeCompare(b.hostname, 'de'),
      name: (a, b) => a.hostname.localeCompare(b.hostname, 'de', { numeric: true }),
      status: (a, b) => rank[stateOf(a)] - rank[stateOf(b)] || a.hostname.localeCompare(b.hostname, 'de'),
    }[sort];
    const bySubnet = new Map();
    for (const d of list) {
      const s = subnetOf(d.ip);
      const key = s ? s.id : 'other';
      if (!bySubnet.has(key)) bySubnet.set(key, { subnet: s, items: [] });
      bySubnet.get(key).items.push(d);
    }
    const ordered = [...subnets.filter((s) => bySubnet.has(s.id)).map((s) => bySubnet.get(s.id))];
    if (bySubnet.has('other')) ordered.push(bySubnet.get('other'));
    for (const g of ordered) g.items.sort(cmp);
    return ordered;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devices, subnets, query, filter, kind, sort]);
  const shown = groups.reduce((n, g) => n + g.items.length, 0);

  const fromPing = (r) => {
    const isIp = /^[\d.]+$|:/.test(r.host);
    onEdit({ ip: r.ip, hostname: isIp ? '' : r.host, monitor: 'ping' });
  };

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="net-toolbar">
        <div className="seg" role="group" aria-label="Status">
          {FILTERS.map(([key, label]) => (
            <button key={key} className={filter === key ? 'on' : ''} onClick={() => setFilter(key)}>
              {label} <span className={`seg-count ${key === 'down' && counts.down ? 'err-text' : ''}`}>{key === 'down' ? counts.down + counts.off : counts[key]}</span>
            </button>
          ))}
        </div>
        <div className="search">
          <Search size={15} />
          <input placeholder="Hostname, IP, MAC, Dienst…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Typ">
          <option value="">Alle Typen</option>
          {kinds.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sortierung">
          {Object.entries(SORTS).map(([k, l]) => <option key={k} value={k}>Sortiert nach {l}</option>)}
        </select>
        <button className="btn edit-only" onClick={onProfiles}><KeyRound size={15} /> SNMP-Zugänge</button>
        <button className="btn primary" onClick={() => onEdit({})}><Plus size={16} /> Gerät</button>
      </div>

      {shown === 0 ? (
        <div className="card empty">
          {devices.length ? 'Keine Geräte für diesen Filter.' : 'Noch keine Geräte erfasst. Lege eines an oder nutze den Netzwerkscan.'}
        </div>
      ) : (
        <div className="card nl">
          <div className="nl-row nl-head" aria-hidden="true">
            <span>Gerät</span><span>IP-Adresse</span><span>Status</span><span>24 Stunden</span>
            <span className="nl-num">CPU</span><span className="nl-num">RAM</span><span className="nl-num">Temp.</span><span />
          </div>
          {groups.map((g) => (
            <section key={g.subnet?.id ?? 'other'}>
              {(groups.length > 1 || g.subnet) && (
                <h2 className="nl-group">
                  {g.subnet ? g.subnet.name : 'Sonstige'}
                  {g.subnet && <span className="mono faint">{g.subnet.cidr}</span>}
                  {g.subnet?.vlan != null && g.subnet.vlan !== '' && <span className="faint">VLAN {g.subnet.vlan}</span>}
                  <span className="faint">{g.items.length} {g.items.length === 1 ? 'Gerät' : 'Geräte'}</span>
                </h2>
              )}
              {g.items.map((d) => <DeviceRow key={d.id} d={d} switchLabel={switchLabel(d)} limits={limits} onEdit={() => onEdit(d)} />)}
            </section>
          ))}
        </div>
      )}

      <PingTool devices={devices} onAdd={fromPing} />
    </div>
  );
}
