// Who is signed in and what they may do: an admin everything, everybody else per area nothing, 'view' or 'edit'.
// The server decides (server/src/access.js); this only keeps the pages from offering what would be refused.
let user = null;
const listeners = new Set();

export const currentUser = () => user;
export const isAdmin = () => Boolean(user?.admin);
export function can(area, level = 'view') {
  if (!user || user.admin) return true;
  const have = user.perms?.[area];
  return level === 'view' ? have === 'view' || have === 'edit' : have === 'edit';
}
export const canEdit = (area) => can(area, 'edit');

// what a browser keeps that is not about the person: light or dark and the width of the sidebar
const DEVICE_KEYS = new Set(['hl-theme', 'hl-sidebar', 'hl-appearance-local']);
const LAST = 'hl-user';

/** tell the pages who is signed in; somebody else on the same browser must not find the previous person's state */
export function setUser(next) {
  if (next) {
    try {
      const last = localStorage.getItem(LAST);
      if (last && last !== String(next.id)) {
        for (const key of Object.keys(localStorage)) if (!DEVICE_KEYS.has(key)) localStorage.removeItem(key);
        delete document.documentElement.dataset.design;
        document.getElementById('hl-custom')?.remove();
        window.dispatchEvent(new Event('hl:theme'));
      }
      localStorage.setItem(LAST, String(next.id));
    } catch {}
  }
  user = next || null;
  listeners.forEach((fn) => fn());
}
export const onUser = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
