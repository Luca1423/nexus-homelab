import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import CrudTable from '../components/CrudTable.jsx';
import { api } from '../api.js';
import { cidrSize, ipInCidr } from '../format.js';
import { portList } from '../rackModels.js';
import { usePoll } from '../components/ui.jsx';
import { DeviceMonitorModal, NetworkScan } from '../components/NetMonitor.jsx';
import NetDevices from '../components/NetDevices.jsx';

const KINDS = ['Server', 'VM', 'LXC', 'Router', 'Switch', 'Access Point', 'Firewall', 'NAS', 'Drucker', 'IoT', 'Client', 'Sonstiges'];

export default function Network() {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState(() => (['subnets', 'scan'].includes(params.get('tab')) ? params.get('tab') : 'devices'));
  // other pages (e.g. Proxmox) link here to document a device: ?new=1&ip=…&hostname=…
  const [prefill] = useState(() => (params.get('new')
    ? { ip: params.get('ip') || '', hostname: params.get('hostname') || '', kind: params.get('kind') || '', mac: params.get('mac') || '', monitor: 'ping' }
    : null));
  // the global search links here with ?q=hostname
  const [initialQuery] = useState(() => params.get('q') || '');
  useEffect(() => { if (params.toString()) setParams({}, { replace: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [devices, setDevices] = useState([]);
  const [subnets, setSubnets] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [racks, setRacks] = useState([]);
  const [monitorOf, setMonitorOf] = useState(null);

  const loadRacks = () => api.get('/api/racks').then(setRacks).catch(() => {});
  const loadDevices = () => api.get('/api/net-devices').then(setDevices).catch(() => {});
  // keep the status fresh
  usePoll(() => { if (tab === 'devices') loadDevices(); }, 30000, [tab]);

  useEffect(() => {
    loadRacks();
    api.get('/api/subnets').then(setSubnets).catch(() => {});
    api.get('/api/inventory').then(setInventory).catch(() => {});
  }, []);

  // rack devices with ports, e.g. switches, that a network device can be plugged into
  const switches = useMemo(() => racks.flatMap((r) => r.devices
    .map((d) => ({ device: d, rack: r, ports: portList(d) }))
    .filter((x) => x.ports.length)), [racks]);
  const switchById = useMemo(() => new Map(switches.map((s) => [s.device.id, s])), [switches]);
  const switchLabel = (r) => {
    const s = switchById.get(r.switch_device);
    if (!s) return null;
    return `${s.device.name} · ${s.ports[r.switch_port]?.label ?? `Port ${r.switch_port + 1}`}`;
  };
  const freePorts = (deviceId, selfId) => {
    const s = switchById.get(Number(deviceId));
    if (!s) return [];
    const used = new Set();
    for (const c of s.rack.cables) {
      if (c.a_device === s.device.id) used.add(c.a_port);
      if (c.b_device === s.device.id) used.add(c.b_port);
    }
    for (const e of s.rack.endpoints || []) if (e.switch_device === s.device.id && e.id !== selfId) used.add(e.switch_port);
    return s.ports.filter((p) => !used.has(p.index));
  };

  const deviceFields = (values) => [
    { key: 'hostname', label: 'Hostname', required: true, placeholder: 'pve01' },
    { key: 'ip', label: 'IP-Adresse', placeholder: '192.168.1.10' },
    { key: 'mac', label: 'MAC-Adresse', placeholder: 'aa:bb:cc:dd:ee:ff' },
    { key: 'vlan', label: 'VLAN', type: 'number', step: 1 },
    { key: 'kind', label: 'Typ', datalist: KINDS },
    { key: 'location', label: 'Standort', placeholder: 'Büro' },
    {
      key: 'switch_device', label: 'Angeschlossen an', type: 'select', resets: ['switch_port'],
      options: [['', '– nicht zugeordnet –'], ...switches.map((s) => [s.device.id, `${s.device.name}${racks.length > 1 ? ` (${s.rack.name})` : ''}`])],
      hint: switches.length ? undefined : 'Lege zuerst einen Switch im Serverschrank an',
    },
    ...(values.switch_device ? [{
      key: 'switch_port', label: 'Port', type: 'select',
      options: [['', '– Port wählen –'], ...freePorts(values.switch_device, values.id).map((p) => [p.index, p.label])],
    }] : []),
    { key: 'ports', label: 'Offene Ports / Dienste', placeholder: '22 SSH, 8006 Proxmox', full: true },
    {
      key: 'inventory_id', label: 'Inventar-Eintrag', type: 'select',
      options: [['', '– keiner –'], ...inventory.map((i) => [i.id, i.name])],
    },
    {
      key: 'monitor', label: 'Überwachung', type: 'select', default: 'none',
      options: [['none', 'Keine'], ['ping', 'Ping'], ['snmp', 'SNMP (inkl. Ports)']],
      hint: values.monitor && values.monitor !== 'none' && !values.ip ? 'Bitte eine IP-Adresse oder einen Hostnamen eintragen' : undefined,
    },
    ...(values.monitor === 'snmp' ? [
      { key: 'snmp_community', label: 'SNMP-Community', placeholder: 'public' },
      { key: 'snmp_version', label: 'SNMP-Version', type: 'select', options: [['2c', 'v2c'], ['1', 'v1']], default: '2c' },
    ] : []),
    ...(values.monitor === 'ping' || values.monitor === 'snmp'
      ? [{ key: 'notify', label: 'Benachrichtigen, wenn das Gerät nicht erreichbar ist', type: 'checkbox', full: true, default: true }]
      : []),
    { key: 'notes', label: 'Notizen', type: 'textarea', full: true },
  ];

  const subnetStats = useMemo(() => Object.fromEntries(subnets.map((s) => [s.id, devices.filter((d) => ipInCidr(d.ip, s.cidr)).length])), [subnets, devices]);

  const subnetColumns = [
    { key: 'name', label: 'Name', render: (r) => <strong>{r.name}</strong> },
    { key: 'cidr', label: 'Netz', className: 'mono' },
    { key: 'vlan', label: 'VLAN' },
    { key: 'gateway', label: 'Gateway', className: 'mono' },
    { key: 'dns', label: 'DNS', className: 'mono' },
    { key: 'dhcp_range', label: 'DHCP-Bereich', className: 'mono' },
    {
      key: 'usage', label: 'Belegt', render: (r) => {
        const size = cidrSize(r.cidr);
        return <span className="mono">{subnetStats[r.id] || 0}{size ? ` / ${size}` : ''}</span>;
      },
    },
  ];

  const subnetFields = [
    { key: 'name', label: 'Name', required: true, placeholder: 'Heimnetz' },
    { key: 'cidr', label: 'Netz (CIDR)', required: true, placeholder: '192.168.1.0/24' },
    { key: 'vlan', label: 'VLAN-ID', type: 'number', step: 1 },
    { key: 'gateway', label: 'Gateway', placeholder: '192.168.1.1' },
    { key: 'dns', label: 'DNS-Server', placeholder: '192.168.1.1' },
    { key: 'dhcp_range', label: 'DHCP-Bereich', placeholder: '192.168.1.100 – 192.168.1.200' },
    { key: 'notes', label: 'Notizen', type: 'textarea', full: true },
  ];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Netzwerk</h1>
          <div className="sub">IP-Adressen, Geräte, VLANs und Subnetze</div>
        </div>
        <div className="spacer" />
        <div className="seg">
          <button className={tab === 'devices' ? 'on' : ''} onClick={() => setTab('devices')}>Geräte</button>
          <button className={tab === 'subnets' ? 'on' : ''} onClick={() => setTab('subnets')}>Subnetze & VLANs</button>
          <button className={tab === 'scan' ? 'on' : ''} onClick={() => setTab('scan')}>Netzwerkscan</button>
        </div>
      </div>
      {tab === 'devices' ? (
        <NetDevices devices={devices} subnets={subnets} fields={deviceFields} switchLabel={switchLabel}
          onChanged={() => Promise.all([loadDevices(), loadRacks()])} onDetails={setMonitorOf} prefill={prefill} initialQuery={initialQuery} />
      ) : tab === 'scan' ? (
        <NetworkScan subnets={subnets} onImported={() => { loadDevices(); setTab('devices'); }} />
      ) : (
        <CrudTable endpoint="/api/subnets" title="Subnetze" singular="Subnetz"
          columns={subnetColumns} fields={subnetFields} defaultSort={{ key: 'vlan', dir: 1 }}
          rows={subnets} onChange={setSubnets} emptyText="Noch keine Subnetze erfasst." />
      )}
      {monitorOf && (
        <DeviceMonitorModal device={monitorOf} onClose={() => setMonitorOf(null)}
          onUpdate={(d) => setDevices((list) => list.map((x) => (x.id === d.id ? d : x)))} />
      )}
    </>
  );
}
