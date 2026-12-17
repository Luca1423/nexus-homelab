import { useEffect, useMemo, useState } from 'react';
import {
  Activity, Box, Cable, CircleHelp, Container, Cpu, HardDrive, MapPin, Monitor, Network as NetworkIcon, Plus, Printer,
  Router, Search, Server, ShieldCheck, Trash2, Wifi, X,
} from 'lucide-react';
import { api } from '../api.js';
import { ipInCidr, ipToNumber, relative } from '../format.js';
import { Field, Modal, toast } from './ui.jsx';

const KIND_ICONS = {
  Server, VM: Box, LXC: Container, Router, Switch: NetworkIcon, 'Access Point': Wifi, Firewall: ShieldCheck,
  NAS: HardDrive, Drucker: Printer, IoT: Cpu, Client: Monitor,
};

const monitored = (d) => d.monitor === 'ping' || d.monitor === 'snmp';
// online, offline, checking or not monitored – what the cards and filters group by
const stateOf = (d) => (!monitored(d) ? 'none' : d.status === 'up' || d.status === 'warn' ? 'up' : d.status === 'down' ? 'down' : 'unknown');
const ms = (v) => (v === null || v === undefined ? '–' : `${v < 10 ? v.toLocaleString('de-DE', { maximumFractionDigits: 1 }) : Math.round(v)} ms`);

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

// ---------- Device cards ----------

function DeviceCard({ device: d, subnet, switchLabel, onEdit, onDetails }) {
  const [ping, setPing] = useState(null);
  const [pinging, setPinging] = useState(false);
  const Icon = KIND_ICONS[d.kind] || CircleHelp;
  const state = stateOf(d);
  const target = (d.ip || d.hostname || '').trim();
  const ports = (d.ports || '').split(',').map((p) => p.trim()).filter(Boolean);
  const vlan = d.vlan ?? subnet?.vlan;

  const runPing = async (e) => {
    e.stopPropagation();
    setPinging(true);
    try {
      setPing(await api.post('/api/ping', { host: target, count: 3 }));
    } catch (err) {
      toast(err.message, true);
    } finally {
      setPinging(false);
    }
  };

  const statusText = {
    up: d.status === 'warn' ? `${ms(d.latency)} · SNMP fehlt` : ms(d.latency),
    down: 'offline',
    unknown: 'wird geprüft',
    none: 'nicht überwacht',
  }[state];

  return (
    <div className={`card dev-card ${state}`} onClick={onEdit} role="button" tabIndex={0}
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && onEdit()}>
      <div className="dev-top">
        <div className="dev-icon"><Icon size={19} /></div>
        <div className="dev-title">
          <strong>{d.hostname}</strong>
          <span>{d.kind || 'Gerät'}{vlan != null && vlan !== '' ? ` · VLAN ${vlan}` : ''}</span>
        </div>
        <span className={`dev-status ${state}`} title={d.last_error || undefined}>
          <span className={`dot ${state === 'up' ? (d.status === 'warn' ? 'warn' : 'up') : state === 'down' ? 'down' : ''}`} />
          {statusText}
        </span>
      </div>

      <div className="dev-addr">
        <span className="mono">{d.ip || <span className="faint">DHCP</span>}</span>
        {d.mac && <span className="mono faint">{d.mac}</span>}
      </div>

      {(switchLabel || d.location || ports.length > 0) && (
        <div className="dev-meta">
          {switchLabel && <span><Cable size={13} />{switchLabel}</span>}
          {d.location && <span><MapPin size={13} />{d.location}</span>}
          {ports.map((p) => <span key={p} className="dev-port mono">{p}</span>)}
        </div>
      )}

      <div className="dev-foot" onClick={(e) => e.stopPropagation()}>
        <button className="btn sm" onClick={runPing} disabled={pinging || !target}>
          <Activity size={13} /> {pinging ? 'Pinge…' : 'Ping'}
        </button>
        {ping && (
          <span className={`dev-ping ${ping.received ? 'ok' : 'bad'}`} title={`${ping.received}/${ping.sent} Antworten · ${relative(ping.ts)}`}>
            {ping.received ? `${ms(ping.avg)}${ping.loss ? ` · ${ping.loss} % Verlust` : ''}` : 'keine Antwort'}
          </span>
        )}
        <div className="spacer" />
        {monitored(d) && (
          <button className="btn sm ghost" onClick={onDetails}>{d.monitor === 'snmp' ? 'Ports & Details' : 'Details'}</button>
        )}
      </div>
    </div>
  );
}

const FILTERS = [['all', 'Alle'], ['up', 'Online'], ['down', 'Offline'], ['none', 'Nicht überwacht']];
const SORTS = { ip: 'IP-Adresse', name: 'Name', status: 'Status' };

export default function NetDevices({ devices, subnets, fields, switchLabel, onChanged, onDetails, prefill, initialQuery }) {
  const [query, setQuery] = useState(initialQuery || '');
  const [filter, setFilter] = useState('all');
  const [kind, setKind] = useState('');
  const [sort, setSort] = useState('ip');
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const subnetOf = (ip) => subnets.find((s) => ipInCidr(ip, s.cidr));
  const counts = useMemo(() => {
    const c = { all: devices.length, up: 0, down: 0, none: 0 };
    for (const d of devices) { const s = stateOf(d); if (s in c) c[s] += 1; }
    return c;
  }, [devices]);
  const kinds = useMemo(() => [...new Set(devices.map((d) => d.kind).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de')), [devices]);

  // filtered devices, grouped by subnet in subnet order; everything else lands in "Sonstige"
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = devices.filter((d) => (filter === 'all' || stateOf(d) === filter)
      && (!kind || d.kind === kind)
      && (!q || [d.hostname, d.ip, d.mac, d.kind, d.location, d.ports, d.notes].some((v) => v && String(v).toLowerCase().includes(q))));
    const rank = { down: 0, unknown: 1, up: 2, none: 3 };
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

  const open = (values) => {
    const blank = {};
    for (const f of fields(values || {})) blank[f.key] = f.default ?? (f.type === 'checkbox' ? false : '');
    setError('');
    setEditing({ ...blank, ...values });
  };

  const save = async (e) => {
    e?.preventDefault();
    setSaving(true);
    setError('');
    try {
      const body = {};
      for (const f of fields(editing)) body[f.key] = editing[f.key];
      if (editing.id) await api.put(`/api/net-devices/${editing.id}`, body);
      else await api.post('/api/net-devices', body);
      setEditing(null);
      await onChanged();
      toast('Gespeichert');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`"${editing.hostname}" wirklich löschen?`)) return;
    await api.del(`/api/net-devices/${editing.id}`);
    setEditing(null);
    onChanged();
  };

  useEffect(() => { if (prefill) open(prefill); }, [prefill]); // eslint-disable-line react-hooks/exhaustive-deps

  const fromPing = (r) => {
    const isIp = /^[\d.]+$|:/.test(r.host);
    open({ ip: r.ip, hostname: isIp ? '' : r.host, monitor: 'ping' });
  };

  return (
    <div className="stack" style={{ gap: 16 }}>
      <PingTool devices={devices} onAdd={fromPing} />

      <div className="net-filters">
        {FILTERS.map(([key, label]) => (
          <button key={key} className={`net-filter ${key} ${filter === key ? 'on' : ''}`} onClick={() => setFilter(key)}>
            <span>{label}</span>
            <strong>{counts[key]}</strong>
          </button>
        ))}
      </div>

      <div className="net-toolbar">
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
        <button className="btn primary" onClick={() => open()}><Plus size={16} /> Gerät</button>
      </div>

      {shown === 0 ? (
        <div className="card empty">
          {devices.length ? 'Keine Geräte für diesen Filter.' : 'Noch keine Geräte erfasst. Lege eines an oder nutze den Netzwerkscan.'}
        </div>
      ) : groups.map((g) => (
        <section key={g.subnet?.id ?? 'other'} className="net-group">
          <div className="net-group-head">
            <h2>{g.subnet ? g.subnet.name : 'Sonstige'}</h2>
            {g.subnet && <span className="mono faint">{g.subnet.cidr}</span>}
            {g.subnet?.vlan != null && g.subnet.vlan !== '' && <span className="badge accent">VLAN {g.subnet.vlan}</span>}
            <span className="badge">{g.items.length}</span>
          </div>
          <div className="dev-grid">
            {g.items.map((d) => (
              <DeviceCard key={d.id} device={d} subnet={g.subnet} switchLabel={switchLabel(d)}
                onEdit={() => open(d)} onDetails={() => onDetails(d)} />
            ))}
          </div>
        </section>
      ))}

      {editing && (
        <Modal wide title={editing.id ? 'Gerät bearbeiten' : 'Gerät hinzufügen'} onClose={() => setEditing(null)}
          footer={(
            <>
              {editing.id && <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
              <div className="spacer" />
              <button className="btn" onClick={() => setEditing(null)}>Abbrechen</button>
              <button className="btn primary" onClick={save} disabled={saving}>Speichern</button>
            </>
          )}>
          <form className="form-grid" onSubmit={save}>
            {fields(editing).map((f) => (
              <Field key={f.key} field={f} value={editing[f.key]} onChange={(k, v) => setEditing((s) => {
                const next = { ...s, [k]: v };
                for (const r of f.resets || []) next[r] = '';
                return next;
              })} />
            ))}
            <button type="submit" hidden />
          </form>
          {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
        </Modal>
      )}
    </div>
  );
}
