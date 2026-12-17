import express from 'express';
import { db, getSetting, setSetting } from './db.js';

// Modules (the tabs of the sidebar) can be switched off under Einstellungen → Module. A module that is off is
// hidden everywhere and its background jobs pause; its data stays. Only the switched-off ones are stored, so
// modules of later versions start switched on. Keep the ids in sync with web/src/modules.js.
export const MODULES = [
  'planner', 'finance', 'food', 'wishlist', 'travel', 'journal', 'photos', 'media', 'games', 'music', 'draw',
  'proxmox', 'services', 'network', 'rack', 'inventory', 'docs', 'files',
];

export function modulesOff() {
  const { off } = getSetting('modules', { off: [] });
  return Array.isArray(off) ? off.filter((id) => MODULES.includes(id)) : [];
}

// A new installation asks which modules to use right after the account was created (web/src/pages/Welcome.jsx).
// Until that is answered no module job runs, so nothing is loaded for a module nobody wants.
export const askForModules = () => setSetting('modules', { off: [], pending: true });
export const modulesPending = () => getSetting('modules', {}).pending === true;
const hasAccount = db.prepare('SELECT 1 FROM users LIMIT 1');
const waiting = () => modulesPending() || !hasAccount.get();

export const moduleOn = (id) => !modulesOff().includes(id);

// the module a page of the portal belongs to; /settings, / and links to other sites belong to none
export function moduleOfUrl(url) {
  const id = /^\/([a-z]+)(?:[/?#]|$)/.exec(String(url || ''))?.[1];
  return MODULES.includes(id) ? id : null;
}

// filter for lists of things with a `url` (search hits, calendar items)
export function urlFilter() {
  const off = new Set(modulesOff());
  return (x) => !off.has(moduleOfUrl(x.url));
}

// a background job that only runs while its module is on, and right away when the module is switched back on
const jobs = new Map();
export function moduleJob(id, fn, { onEnable = true } = {}) {
  const job = () => (moduleOn(id) && !waiting() ? fn() : undefined);
  if (onEnable) jobs.set(id, [...(jobs.get(id) || []), job]);
  return job;
}

export const modulesRouter = express.Router();

modulesRouter.get('/modules', (req, res) => res.json({ off: modulesOff() }));

modulesRouter.put('/modules', (req, res) => {
  const before = modulesPending() ? MODULES : modulesOff();
  const wanted = Array.isArray(req.body?.off) ? req.body.off : [];
  const off = MODULES.filter((id) => wanted.includes(id));
  setSetting('modules', { off });
  res.json({ off });
  for (const id of before.filter((x) => !off.includes(x))) {
    for (const job of jobs.get(id) || []) Promise.resolve().then(job).catch((e) => console.error(`Modul ${id}:`, e.message));
  }
});
