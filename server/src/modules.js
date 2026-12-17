import express from 'express';
import { getSetting, setSetting } from './db.js';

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
  const job = () => (moduleOn(id) ? fn() : undefined);
  if (onEnable) jobs.set(id, [...(jobs.get(id) || []), job]);
  return job;
}

export const modulesRouter = express.Router();

modulesRouter.get('/modules', (req, res) => res.json({ off: modulesOff() }));

modulesRouter.put('/modules', (req, res) => {
  const before = modulesOff();
  const wanted = Array.isArray(req.body?.off) ? req.body.off : [];
  const off = MODULES.filter((id) => wanted.includes(id));
  setSetting('modules', { off });
  res.json({ off });
  for (const id of before.filter((x) => !off.includes(x))) {
    for (const job of jobs.get(id) || []) Promise.resolve().then(job).catch((e) => console.error(`Modul ${id}:`, e.message));
  }
});
