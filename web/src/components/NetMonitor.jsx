import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Radar, Download } from 'lucide-react';
import { api } from '../api.js';
import { Modal, toast } from './ui.jsx';
import { bytes, duration, relative } from '../format.js';

// ethernetCsmacd, fastEther, gigabitEthernet, ieee80211 – the ports people actually plug things into
const PHYSICAL = new Set([6, 62, 117, 71]);

export function bits(bps) {
  if (bps === null || bps === undefined) return '–';
  const units = ['bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s', 'Tbit/s'];
  let v = bps;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v.toLocaleString('de-DE', { maximumFractionDigits: v < 10 && i ? 1 : 0 })} ${units[i]}`;
}

const speed = (s) => (!s ? '–' : s >= 1e9 ? `${s / 1e9} G` : s >= 1e6 ? `${s / 1e6} M` : `${Math.round(s / 1e3)} k`);
const parse = (j) => { try { return j ? JSON.parse(j) : null; } catch { return null; } };

export function StatusDot({ device }) {
  if (!device.monitor || device.monitor === 'none') return <span className="faint">–</span>;
  const s = device.status || 'unknown';
  const label = { up: 'erreichbar', down: 'nicht erreichbar', warn: 'erreichbar, SNMP antwortet nicht', unknown: 'wird geprüft' }[s];
  return (
    <span className="row nowrap" style={{ gap: 7 }} title={`${label}${device.last_error ? ` – ${device.last_error}` : ''}`}>
      <span className={`dot ${s}`} />
      <span className="faint mono">{s === 'up' || s === 'warn' ? `${device.latency ?? 0} ms` : s === 'down' ? 'offline' : '…'}</span>
    </span>
  );
}

export function DeviceMonitorModal({ device: initial, onClose, onUpdate }) {
  const [device, setDevice] = useState(initial);
  const [checking, setChecking] = useState(false);
  const [onlyPhysical, setOnlyPhysical] = useState(true);
  const [onlyUp, setOnlyUp] = useState(false);

  const refresh = async (force) => {
    setChecking(true);
    try {
      const d = force ? await api.post(`/api/net-devices/${initial.id}/check`) : (await api.get('/api/net-devices')).find((x) => x.id === initial.id);
      if (d) { setDevice(d); onUpdate?.(d); }
    } catch (e) {
      toast(e.message, true);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    const t = setInterval(() => refresh(false), 30000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const info = parse(device.snmp_info);
  const ports = parse(device.snmp_ports)?.ports || [];
  const shown = ports.filter((p) => (!onlyPhysical || PHYSICAL.has(p.type)) && (!onlyUp || p.oper === 'up'));
  const upCount = ports.filter((p) => PHYSICAL.has(p.type) && p.oper === 'up').length;
  const physCount = ports.filter((p) => PHYSICAL.has(p.type)).length;
  const memPct = info?.memTotal ? (info.memUsed / info.memTotal) * 100 : null;

  return (
    <Modal wide title={device.hostname} onClose={onClose}
      footer={(
        <>
          <span className="faint" style={{ fontSize: 12.5 }}>
            {device.last_check ? `Zuletzt geprüft ${relative(device.last_check)}` : 'Noch nicht geprüft'} · automatisch jede Minute
          </span>
          <div className="spacer" />
          <button className="btn" onClick={() => refresh(true)} disabled={checking}><RefreshCw size={14} /> {checking ? 'Prüfe…' : 'Jetzt prüfen'}</button>
          <button className="btn primary" onClick={onClose}>Schließen</button>
        </>
      )}>
      <div className="stack">
        <div className="mon-tiles">
          <div className="mon-tile"><span>Status</span><strong><StatusDot device={device} /></strong></div>
          <div className="mon-tile"><span>Überwachung</span><strong>{device.monitor === 'snmp' ? `SNMP v${device.snmp_version || '2c'}` : 'Ping'}</strong></div>
          {info?.uptime != null && <div className="mon-tile"><span>Laufzeit</span><strong>{duration(info.uptime / 100)}</strong></div>}
          {info?.cpu != null && <div className="mon-tile"><span>CPU</span><strong>{info.cpu} %</strong></div>}
          {memPct !== null && <div className="mon-tile"><span>RAM</span><strong>{Math.round(memPct)} %</strong><small>{bytes(info.memUsed)} / {bytes(info.memTotal)}</small></div>}
          {physCount > 0 && <div className="mon-tile"><span>Ports aktiv</span><strong>{upCount} / {physCount}</strong></div>}
        </div>

        {device.last_error && <div className="info-box" style={{ background: 'var(--warn-soft)' }}>{device.last_error}</div>}

        {info && (
          <dl className="kv">
            {info.name && <><dt>SNMP-Name</dt><dd>{info.name}</dd></>}
            {info.descr && <><dt>Beschreibung</dt><dd>{info.descr}</dd></>}
            {info.location && <><dt>Standort</dt><dd>{info.location}</dd></>}
            {info.contact && <><dt>Kontakt</dt><dd>{info.contact}</dd></>}
          </dl>
        )}

        {device.monitor === 'snmp' && (
          <div>
            <div className="row" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 14 }}>Ports</strong>
              <div className="spacer" style={{ flex: 1 }} />
              <label className="check"><input type="checkbox" checked={onlyPhysical} onChange={(e) => setOnlyPhysical(e.target.checked)} /> nur Netzwerkports</label>
              <label className="check"><input type="checkbox" checked={onlyUp} onChange={(e) => setOnlyUp(e.target.checked)} /> nur aktive</label>
            </div>
            {!ports.length ? (
              <div className="empty" style={{ padding: 20 }}>Noch keine Portdaten. {device.status === 'unknown' ? 'Die erste Abfrage läuft gleich.' : ''}</div>
            ) : (
              <div className="table-wrap mon-ports">
                <table className="table">
                  <thead>
                    <tr><th>Port</th><th>Beschreibung</th><th className="num">Speed</th><th className="num">Eingang</th><th className="num">Ausgang</th><th className="num">Fehler</th></tr>
                  </thead>
                  <tbody>
                    {shown.map((p) => (
                      <tr key={p.index} className={p.oper !== 'up' ? 'port-off' : ''}>
                        <td className="nowrap">
                          <span className={`dot ${p.admin === 'down' ? '' : p.oper === 'up' ? 'up' : 'down'}`} style={{ marginRight: 8 }}
                            title={p.admin === 'down' ? 'deaktiviert' : p.oper === 'up' ? 'verbunden' : 'kein Link'} />
                          <span className="mono">{p.name}</span>
                        </td>
                        <td>{p.alias || <span className="faint">{p.descr !== p.name ? p.descr : '–'}</span>}</td>
                        <td className="num mono">{p.oper === 'up' ? speed(p.speed) : '–'}</td>
                        <td className="num mono">{bits(p.inRate)}</td>
                        <td className="num mono">{bits(p.outRate)}</td>
                        <td className={`num mono ${(p.inErrors || p.outErrors) ? '' : 'faint'}`}>{(p.inErrors || 0) + (p.outErrors || 0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!shown.length && <div className="empty" style={{ padding: 20 }}>Keine Ports für diesen Filter.</div>}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function NetworkScan({ subnets, onImported }) {
  const [form, setForm] = useState({ cidr: subnets[0]?.cidr || '', community: 'public', version: '2c', snmp: true });
  const [scan, setScan] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [importing, setImporting] = useState(false);

  useEffect(() => { api.get('/api/scan').then((s) => s && setScan(s)).catch(() => {}); }, []);
  useEffect(() => {
    if (!form.cidr && subnets[0]) setForm((f) => ({ ...f, cidr: subnets[0].cidr }));
  }, [subnets]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!scan || scan.done) return undefined;
    const t = setTimeout(() => api.get('/api/scan').then(setScan).catch(() => {}), 1000);
    return () => clearTimeout(t);
  }, [scan]);

  // preselect new devices once the scan finishes
  useEffect(() => {
    if (scan?.done) setSelected(new Set(scan.results.filter((r) => !r.existing && r.snmp).map((r) => r.ip)));
  }, [scan?.done, scan?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async (e) => {
    e?.preventDefault();
    try {
      setSelected(new Set());
      setScan(await api.post('/api/scan', form));
    } catch (err) {
      toast(err.message, true);
    }
  };

  const results = scan?.results || [];
  const running = scan && !scan.done;
  const toggle = (ip) => setSelected((s) => { const n = new Set(s); if (n.has(ip)) n.delete(ip); else n.add(ip); return n; });
  const allOn = results.length > 0 && results.every((r) => selected.has(r.ip));
  const stats = useMemo(() => ({ snmp: results.filter((r) => r.snmp).length, fresh: results.filter((r) => !r.existing).length }), [results]);

  const importSelected = async () => {
    setImporting(true);
    let n = 0;
    try {
      for (const r of results.filter((x) => selected.has(x.ip))) {
        const monitor = r.snmp ? 'snmp' : 'ping';
        const mon = { monitor, snmp_community: r.snmp ? form.community : null, snmp_version: r.snmp ? form.version : null };
        if (r.existing) {
          await api.put(`/api/net-devices/${r.existing.id}`, mon);
        } else {
          await api.post('/api/net-devices', {
            hostname: r.snmp?.name || r.dns?.split('.')[0] || r.ip,
            ip: r.ip,
            kind: r.kind || '',
            location: r.snmp?.location || '',
            notes: r.snmp?.descr || '',
            ...mon,
          });
        }
        n++;
      }
      toast(`${n} ${n === 1 ? 'Gerät' : 'Geräte'} übernommen`);
      onImported?.();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="stack" style={{ gap: 16 }}>
      <form className="card" onSubmit={start}>
        <div className="card-head"><Radar size={16} /><h2>Netzwerkscan</h2></div>
        <div className="card-body">
          <div className="scan-form">
            <label className="field">
              <span>Netz</span>
              <input list="scan-nets" value={form.cidr} placeholder="192.168.1.0/24" onChange={(e) => setForm({ ...form, cidr: e.target.value })} />
              <datalist id="scan-nets">{subnets.map((s) => <option key={s.id} value={s.cidr}>{s.name}</option>)}</datalist>
            </label>
            <label className="field">
              <span>SNMP-Community</span>
              <input value={form.community} onChange={(e) => setForm({ ...form, community: e.target.value })} disabled={!form.snmp} />
            </label>
            <label className="field">
              <span>SNMP-Version</span>
              <select value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} disabled={!form.snmp}>
                <option value="2c">v2c</option><option value="1">v1</option>
              </select>
            </label>
            <label className="check" style={{ alignSelf: 'end', paddingBottom: 9 }}>
              <input type="checkbox" checked={form.snmp} onChange={(e) => setForm({ ...form, snmp: e.target.checked })} /> SNMP abfragen
            </label>
            <button className="btn primary" style={{ alignSelf: 'end' }} disabled={running || !form.cidr}><Radar size={15} /> {running ? 'Scan läuft…' : 'Scan starten'}</button>
          </div>
          <div className="hint" style={{ marginTop: 8 }}>Pingt alle Adressen im Netz an und fragt per SNMP Name und Typ ab. Ein /24-Netz dauert etwa 10–20 Sekunden.</div>
          {scan && (
            <div style={{ marginTop: 14 }}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
                <span>{running ? `Scanne ${scan.cidr} …` : `Scan von ${scan.cidr} abgeschlossen`}</span>
                <span className="faint mono">{scan.scanned} / {scan.total}</span>
              </div>
              <div className="bar"><div style={{ width: `${(scan.scanned / Math.max(1, scan.total)) * 100}%` }} /></div>
              {scan.error && <div className="error-box" style={{ marginTop: 10 }}>{scan.error}</div>}
            </div>
          )}
        </div>
      </form>

      {results.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h2>Gefunden</h2>
            <span className="badge">{results.length}</span>
            <span className="badge accent">{stats.snmp} mit SNMP</span>
            <span className="badge">{stats.fresh} neu</span>
            <div className="spacer" />
            <button className="btn primary" disabled={!selected.size || importing || running} onClick={importSelected}>
              <Download size={15} /> {importing ? 'Übernehme…' : `${selected.size} übernehmen`}
            </button>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 30 }}><input type="checkbox" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(results.map((r) => r.ip)))} /></th>
                  <th>IP-Adresse</th><th>Name</th><th>Typ</th><th>Beschreibung</th><th className="num">Ping</th><th>SNMP</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.ip} className="clickable" onClick={() => toggle(r.ip)}>
                    <td><input type="checkbox" checked={selected.has(r.ip)} onChange={() => toggle(r.ip)} onClick={(e) => e.stopPropagation()} /></td>
                    <td className="mono nowrap">{r.ip}</td>
                    <td>
                      <strong>{r.snmp?.name || r.dns || <span className="faint">–</span>}</strong>
                      {r.existing && <span className="badge" style={{ marginLeft: 8 }}>erfasst als {r.existing.hostname}</span>}
                    </td>
                    <td>{r.kind ? <span className="badge">{r.kind}</span> : <span className="faint">–</span>}</td>
                    <td className="scan-descr" title={r.snmp?.descr || ''}>{r.snmp?.descr || <span className="faint">–</span>}</td>
                    <td className="num mono">{r.ping !== null ? `${r.ping} ms` : <span className="faint">–</span>}</td>
                    <td>{r.snmp ? <span className="badge ok">ja</span> : <span className="faint">nein</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card-body hint" style={{ borderTop: '1px solid var(--border)' }}>
            Geräte mit SNMP werden per SNMP überwacht (inkl. Ports), alle anderen per Ping. Bereits erfasste Geräte bekommen nur die Überwachung dazu.
          </div>
        </div>
      )}
      {scan?.done && !results.length && <div className="card empty">Keine Geräte gefunden.</div>}
    </div>
  );
}
