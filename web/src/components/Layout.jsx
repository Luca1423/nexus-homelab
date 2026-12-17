import { Component, Suspense, lazy, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  LayoutDashboard, Cpu, Globe, Server, FileText, Network, Package, FolderOpen, Settings, LogOut, Sun, Moon, Menu,
  PanelLeftClose, PanelLeftOpen, Images, Search, Clapperboard, Wallet, Plane, Music, NotebookPen, CalendarCheck, ChevronDown, CookingPot, Gift, Gamepad2, Brush,
} from 'lucide-react';
import { api } from '../api.js';
import { ToastHost } from './ui.jsx';
import CommandPalette from './CommandPalette.jsx';
import NexusLogo from './NexusLogo.jsx';
import { effectiveTheme, setMode, syncAppearance } from '../theme.js';

const MiniPlayer = lazy(() => import('./MiniPlayer.jsx'));

// sidebar categories; each one can be folded away (remembered per device)
const NAV = [
  { section: 'Übersicht', items: [
    { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
    { to: '/planner', label: 'Planer', icon: CalendarCheck },
  ] },
  { section: 'Alltag', items: [
    { to: '/finance', label: 'Finanzen', icon: Wallet },
    { to: '/food', label: 'Essen', icon: CookingPot },
    { to: '/wishlist', label: 'Wunschliste', icon: Gift },
    { to: '/travel', label: 'Reisen', icon: Plane },
    { to: '/journal', label: 'Tagebuch', icon: NotebookPen },
  ] },
  { section: 'Medien', items: [
    { to: '/photos', label: 'Fotos', icon: Images },
    { to: '/media', label: 'Filme & Serien', icon: Clapperboard },
    { to: '/games', label: 'Spiele', icon: Gamepad2 },
    { to: '/music', label: 'Musik', icon: Music },
    { to: '/draw', label: 'Zeichnen', icon: Brush },
  ] },
  { section: 'Homelab', items: [
    { to: '/proxmox', label: 'Proxmox', icon: Cpu },
    { to: '/services', label: 'Dienste', icon: Globe },
    { to: '/network', label: 'Netzwerk', icon: Network },
    { to: '/rack', label: 'Serverschrank', icon: Server },
    { to: '/inventory', label: 'Inventar', icon: Package },
  ] },
  { section: 'Ablage', items: [
    { to: '/docs', label: 'Dokumente', icon: FileText },
    { to: '/files', label: 'Dateien', icon: FolderOpen },
  ] },
  { section: 'System', items: [
    { to: '/settings', label: 'Einstellungen', icon: Settings },
  ] },
];
const isActive = (item, path) => (item.end ? path === item.to : path === item.to || path.startsWith(`${item.to}/`));

class PageBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidUpdate(prev) {
    if (prev.path !== this.props.path && this.state.error) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card empty">
        <div>Diese Seite konnte nicht angezeigt werden.</div>
        <div className="faint mono" style={{ fontSize: 12, marginTop: 6 }}>{String(this.state.error.message || this.state.error)}</div>
        <button className="btn sm" style={{ marginTop: 12 }} onClick={() => this.setState({ error: null })}>Erneut versuchen</button>
      </div>
    );
  }
}

export function useTheme() {
  const [theme, setTheme] = useState(effectiveTheme);
  useEffect(() => {
    const sync = () => setTheme(effectiveTheme());
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    window.addEventListener('hl:theme', sync);
    mq.addEventListener('change', sync);
    return () => { window.removeEventListener('hl:theme', sync); mq.removeEventListener('change', sync); };
  }, []);
  const toggle = () => setMode(effectiveTheme() === 'dark' ? 'light' : 'dark');
  return [theme, toggle];
}

export default function Layout({ user, onLogout }) {
  const [theme, toggleTheme] = useTheme();
  useEffect(() => { syncAppearance(); }, []);
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('hl-sidebar') === 'collapsed'; } catch { return false; } });
  const location = useLocation();
  const fullBleed = /^\/services\/\d+\/view/.test(location.pathname) || /^\/draw\/\d+/.test(location.pathname);
  const wide = location.pathname === '/';
  const immersive = location.pathname.startsWith('/music');
  const [searching, setSearching] = useState(false);
  const [folded, setFolded] = useState(() => { try { return JSON.parse(localStorage.getItem('hl-nav-folded') || '[]'); } catch { return []; } });
  const toggleSection = (name) => setFolded((f) => {
    const next = f.includes(name) ? f.filter((x) => x !== name) : [...f, name];
    try { localStorage.setItem('hl-nav-folded', JSON.stringify(next)); } catch {}
    return next;
  });

  // Ctrl+K / Cmd+K anywhere, or "/" outside of text fields
  useEffect(() => {
    const onKey = (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => setOpen(false), [location.pathname]);

  const toggleCollapsed = () => setCollapsed((c) => {
    try { localStorage.setItem('hl-sidebar', c ? 'open' : 'collapsed'); } catch {}
    // charts and the map measure their container; let them pick up the new width
    setTimeout(() => window.dispatchEvent(new Event('resize')), 220);
    return !c;
  });

  const logout = async () => {
    await api.post('/api/auth/logout').catch(() => {});
    onLogout();
  };

  return (
    <div className="app">
      <aside className={`sidebar ${open ? 'open' : ''} ${collapsed ? 'collapsed' : ''}`}>
        <div className="brand">
          <div className="brand-logo"><NexusLogo size={19} /></div>
          <span className="brand-name">Nexus</span>
          <button className="collapse-btn" onClick={toggleCollapsed} title={collapsed ? 'Seitenleiste ausklappen' : 'Seitenleiste einklappen'}>
            {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </div>
        <button className="nav-search" onClick={() => setSearching(true)} title="Suchen (Strg+K)">
          <Search size={16} /> <span className="nav-label">Suchen…</span> <kbd className="nav-label">Strg K</kbd>
        </button>
        <nav className="nav">
          {NAV.map((group) => {
            // a folded category still shows the page you are on; the icon-only sidebar shows everything
            const isFolded = !collapsed && folded.includes(group.section);
            const items = isFolded ? group.items.filter((item) => isActive(item, location.pathname)) : group.items;
            return (
              <div key={group.section} className={`nav-group ${isFolded ? 'folded' : ''}`}>
                <button type="button" className="nav-section" onClick={() => toggleSection(group.section)} aria-expanded={!isFolded}
                  title={collapsed ? undefined : isFolded ? `${group.section} ausklappen` : `${group.section} einklappen`}>
                  <span>{group.section}</span>
                  <ChevronDown size={13} className="nav-fold" />
                </button>
                {items.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.end} title={collapsed ? item.label : undefined}>
                    <item.icon size={18} /> <span className="nav-label">{item.label}</span>
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <span className="user" title={user.username}>{user.username}</span>
          <button onClick={toggleTheme} title={theme === 'dark' ? 'Helles Design' : 'Dunkles Design'}>
            {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
          </button>
          <button onClick={logout} title="Abmelden"><LogOut size={17} /></button>
        </div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <div className="main">
        <div className="topbar">
          <button className="btn icon ghost" onClick={() => setOpen(true)} aria-label="Menü"><Menu size={20} /></button>
          <strong>Nexus</strong>
          <span className="spacer" />
          <button className="btn icon ghost" onClick={() => setSearching(true)} aria-label="Suchen"><Search size={19} /></button>
        </div>
        <main className={`content ${fullBleed ? 'full' : ''} ${wide ? 'wide' : ''} ${immersive ? 'immersive' : ''}`}>
          <PageBoundary path={location.pathname}>
            <Suspense fallback={<div className="page-loading"><div className="spinner" /></div>}><Outlet context={{ user }} /></Suspense>
          </PageBoundary>
        </main>
        {!fullBleed && <Suspense fallback={null}><MiniPlayer /></Suspense>}
      </div>
      <ToastHost />
      {searching && <CommandPalette onClose={() => setSearching(false)} />}
    </div>
  );
}
