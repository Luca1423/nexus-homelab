import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Globe, Monitor, Cpu, Network, Server, Package, FileText, File, Folder, Link2, LayoutGrid, Tv, Film, Plane, NotebookPen, CircleCheck, CalendarDays, CookingPot, Mail, Gift, Gamepad2 } from 'lucide-react';
import { api } from '../api.js';

// icon and label per kind of entry, shared with the global search
export const TYPE_META = {
  service: { icon: Globe, label: 'Dienst', group: 'Dienste' },
  guest: { icon: Monitor, label: 'VM / Container', group: 'VMs & Container' },
  node: { icon: Cpu, label: 'Proxmox-Host', group: 'Proxmox' },
  netdevice: { icon: Network, label: 'Netzwerkgerät', group: 'Netzwerk' },
  rack: { icon: LayoutGrid, label: 'Serverschrank', group: 'Serverschrank' },
  rackdevice: { icon: Server, label: 'Gerät im Rack', group: 'Serverschrank' },
  inventory: { icon: Package, label: 'Inventar', group: 'Inventar' },
  doc: { icon: FileText, label: 'Dokument', group: 'Dokumente' },
  file: { icon: File, label: 'Datei', group: 'Dateien' },
  folder: { icon: Folder, label: 'Ordner', group: 'Dateien' },
  series: { icon: Tv, label: 'Serie', group: 'Filme & Serien' },
  movie: { icon: Film, label: 'Film', group: 'Filme & Serien' },
  game: { icon: Gamepad2, label: 'Spiel', group: 'Spiele' },
  trip: { icon: Plane, label: 'Reise', group: 'Reisen' },
  journal: { icon: NotebookPen, label: 'Tagebuch', group: 'Tagebuch' },
  task: { icon: CircleCheck, label: 'Aufgabe', group: 'Planer' },
  event: { icon: CalendarDays, label: 'Termin', group: 'Planer' },
  recipe: { icon: CookingPot, label: 'Rezept', group: 'Essen' },
  letter: { icon: Mail, label: 'Brief', group: 'Briefe' },
  wish: { icon: Gift, label: 'Wunsch', group: 'Wunschliste' },
};

const statusDot = (s) => ({ up: 'up', running: 'running', down: 'down', stopped: 'stopped', paused: 'paused', warn: 'warn' }[s] || null);

// `refresh` reloads quietly (keeps the old list on screen), a new type/id starts over
export function useRelated(type, id, refresh) {
  const [list, setList] = useState(null);
  const shown = useRef(null);
  useEffect(() => {
    if (!type || id === undefined || id === null) return undefined;
    let alive = true;
    if (shown.current !== `${type}:${id}`) setList(null);
    shown.current = `${type}:${id}`;
    api.get(`/api/links?type=${type}&id=${encodeURIComponent(id)}`).then((l) => alive && setList(l)).catch(() => alive && setList([]));
    return () => { alive = false; };
  }, [type, id, refresh]);
  return list;
}

export function RelatedList({ list, compact }) {
  if (!list) return <div className="related-empty"><div className="spinner" /></div>;
  if (!list.length) return <div className="related-empty faint">Keine Verknüpfungen gefunden.</div>;
  return (
    <div className={`related-list ${compact ? 'compact' : ''}`}>
      {list.map((r) => {
        const meta = TYPE_META[r.type] || TYPE_META.file;
        const dot = statusDot(r.status);
        return (
          <Link key={`${r.type}:${r.id}`} to={r.url} className="related-row" title={r.reasons.join(' · ')}>
            <span className="related-ic"><meta.icon size={15} /></span>
            <span className="related-main">
              <strong>{r.title}{dot && <span className={`dot ${dot}`} />}</strong>
              <small>{meta.label} · {r.reasons.join(' · ')}</small>
            </span>
          </Link>
        );
      })}
    </div>
  );
}

// card with everything connected to one entry: same IP, same inventory item, rack port, doc mentions
export default function Related({ type, id, title = 'Verknüpft mit', refresh }) {
  const list = useRelated(type, id, refresh);
  return (
    <div className="card">
      <div className="card-head">
        <Link2 size={16} className="faint" /><h2>{title}</h2>
        {list?.length > 0 && <span className="badge">{list.length}</span>}
      </div>
      <RelatedList list={list} />
    </div>
  );
}
