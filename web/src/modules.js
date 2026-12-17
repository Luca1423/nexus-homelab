import { useSyncExternalStore } from 'react';
import {
  CalendarCheck, Wallet, CookingPot, Gift, Plane, NotebookPen, Images, Clapperboard, Gamepad2, Music, Brush,
  Cpu, Globe, Network, Server, Package, FileText, FolderOpen,
} from 'lucide-react';
import { api } from './api.js';

// The tabs that can be switched off under Einstellungen → Module; `id` is also the first part of the address.
// Keep the ids in sync with server/src/modules.js. `needs`: what it takes besides Nexus (shown on the first start).
export const MODULES = [
  { id: 'planner', section: 'Übersicht', label: 'Planer', icon: CalendarCheck, text: 'Aufgaben, Termine, Müllabfuhr und Erinnerungen' },
  { id: 'finance', section: 'Alltag', label: 'Finanzen', icon: Wallet, text: 'Ausgaben mit Kategorien' },
  { id: 'food', section: 'Alltag', label: 'Essen', icon: CookingPot, text: 'Wochenplan, Rezepte und Einkaufsliste' },
  { id: 'wishlist', section: 'Alltag', label: 'Wunschliste', icon: Gift, text: 'Wünsche mit täglicher Preisprüfung' },
  { id: 'travel', section: 'Alltag', label: 'Reisen', icon: Plane, text: 'Reiseplanung, Buchungen und Packlisten' },
  { id: 'journal', section: 'Alltag', label: 'Tagebuch', icon: NotebookPen, text: 'Tägliche Einträge mit Stimmung, Arbeit und Essen' },
  { id: 'photos', section: 'Medien', label: 'Fotos', icon: Images, text: 'Bilder und Diashow aus Immich', needs: 'Immich-Server' },
  { id: 'media', section: 'Medien', label: 'Filme & Serien', icon: Clapperboard, text: 'Merkliste, Fortschritt und neue Folgen', needs: 'TMDB-Schlüssel (kostenlos)' },
  { id: 'games', section: 'Medien', label: 'Spiele', icon: Gamepad2, text: 'Spieleliste mit Steam-Abgleich', needs: 'IGDB-Schlüssel (kostenlos)' },
  { id: 'music', section: 'Medien', label: 'Musik', icon: Music, text: 'Spotify steuern und Songs bewerten', needs: 'Spotify-Konto' },
  { id: 'draw', section: 'Medien', label: 'Zeichnen', icon: Brush, text: 'Zeichnungen mit Ebenen' },
  { id: 'proxmox', section: 'Homelab', label: 'Proxmox', icon: Cpu, text: 'Nodes, VMs und Container überwachen und steuern', needs: 'Proxmox VE' },
  { id: 'services', section: 'Homelab', label: 'Dienste', icon: Globe, text: 'Links mit Verfügbarkeits-Check' },
  { id: 'network', section: 'Homelab', label: 'Netzwerk', icon: Network, text: 'Geräte, IP-Adressen und Überwachung' },
  { id: 'rack', section: 'Homelab', label: 'Serverschrank', icon: Server, text: 'Rack zeichnen und Ports belegen' },
  { id: 'inventory', section: 'Homelab', label: 'Inventar', icon: Package, text: 'Geräte, Kaufpreise und Garantien' },
  { id: 'docs', section: 'Ablage', label: 'Dokumente', icon: FileText, text: 'Dokumentation und gescannte Briefe' },
  { id: 'files', section: 'Ablage', label: 'Dateien', icon: FolderOpen, text: 'Dateiablage auf dem Server' },
];
export const MODULE = Object.fromEntries(MODULES.map((m) => [m.id, m]));

// the last known state is kept on the device, so switched-off tabs don't flash up while the page loads
const KEY = 'hl-modules-off';
const listeners = new Set();
let off = new Set();
try { off = new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch {}

function apply(list) {
  if (list.length === off.size && list.every((id) => off.has(id))) return;
  off = new Set(list);
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch {}
  listeners.forEach((fn) => fn());
}

export const loadModules = () => api.get('/api/modules').then((r) => apply(r.off)).catch(() => {});
export const saveModules = (list) => api.put('/api/modules', { off: list }).then((r) => apply(r.off));

const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
/** the switched-off module ids (a Set); re-renders when a switch changes */
export const useModulesOff = () => useSyncExternalStore(subscribe, () => off);

export const moduleOn = (id) => !off.has(id);

// the module an address belongs to, null for the dashboard, the settings and other sites
export function moduleOfUrl(url) {
  const id = /^\/([a-z]+)(?:[/?#]|$)/.exec(url || '')?.[1];
  return id && MODULE[id] ? id : null;
}
export const urlOn = (url) => !off.has(moduleOfUrl(url));
