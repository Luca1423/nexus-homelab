import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { FILES_DIR, IMAGES_DIR } from '../db.js';
import { HttpError, ah } from '../util.js';

export const filesRouter = express.Router();

function resolveInside(base, rel = '') {
  const full = path.resolve(base, '.' + path.sep + String(rel));
  if (full !== base && !full.startsWith(base + path.sep)) throw new HttpError(400, 'Ungültiger Pfad');
  return full;
}

function cleanName(name) {
  const n = String(name || '').replace(/[/\\\0]/g, '').trim();
  if (!n || n === '.' || n === '..') throw new HttpError(400, 'Ungültiger Name');
  return n;
}

function uniqueName(dir, name) {
  if (!fs.existsSync(path.join(dir, name))) return name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!fs.existsSync(path.join(dir, candidate))) return candidate;
  }
}

// multer delivers original names as latin1; browsers send UTF-8.
const utf8Name = (name) => Buffer.from(name, 'latin1').toString('utf8');

filesRouter.get('/files', (req, res) => {
  const dir = resolveInside(FILES_DIR, req.query.path);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new HttpError(404, 'Ordner nicht gefunden');
  const entries = fs.readdirSync(dir, { withFileTypes: true }).map((e) => {
    const st = fs.statSync(path.join(dir, e.name));
    return { name: e.name, dir: e.isDirectory(), size: e.isDirectory() ? null : st.size, mtime: st.mtimeMs };
  });
  entries.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, 'de'));
  res.json(entries);
});

filesRouter.post('/files/mkdir', (req, res) => {
  const parent = resolveInside(FILES_DIR, req.body?.path);
  const dir = path.join(parent, cleanName(req.body?.name));
  if (fs.existsSync(dir)) throw new HttpError(409, 'Existiert bereits');
  fs.mkdirSync(dir);
  res.json({ ok: true });
});

const fileUpload = multer({
  storage: multer.diskStorage({
    destination(req, file, cb) {
      try {
        const dir = resolveInside(FILES_DIR, req.query.path);
        if (!fs.existsSync(dir)) throw new HttpError(404, 'Ordner nicht gefunden');
        cb(null, dir);
      } catch (e) {
        cb(e);
      }
    },
    filename(req, file, cb) {
      try {
        const dir = resolveInside(FILES_DIR, req.query.path);
        cb(null, uniqueName(dir, cleanName(path.basename(utf8Name(file.originalname)))));
      } catch (e) {
        cb(e);
      }
    },
  }),
});

filesRouter.post('/files/upload', fileUpload.array('files'), (req, res) => {
  res.json({ ok: true, files: (req.files || []).map((f) => f.filename) });
});

filesRouter.get('/files/download', (req, res) => {
  const file = resolveInside(FILES_DIR, req.query.path);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, 'Datei nicht gefunden');
  res.download(file, path.basename(file));
});

// inline view for the preview dialog. Uploaded files must never run as part of the portal: markup and scripts
// are sent as plain text, and everything except PDFs (the browser's PDF viewer refuses to work in a sandbox)
// opens in a script-free sandbox with its own origin, so even an XML or SVG file with a script in it stays inert.
const ACTIVE = /\.(html?|xht|xhtml|xml|xsl|xslt|js|mjs|cjs)$/i;
const SANDBOX = "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'";
filesRouter.get('/files/raw', (req, res) => {
  const file = resolveInside(FILES_DIR, req.query.path);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, 'Datei nicht gefunden');
  const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=60' };
  if (!/\.pdf$/i.test(file)) headers['Content-Security-Policy'] = SANDBOX;
  if (ACTIVE.test(file)) headers['Content-Type'] = 'text/plain; charset=utf-8';
  res.sendFile(file, { dotfiles: 'allow', headers });
});

// size and number of everything below the files folder
filesRouter.get('/files/stats', (req, res) => {
  let size = 0;
  let files = 0;
  let folders = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { folders++; walk(full); } else if (e.isFile()) { files++; size += fs.statSync(full).size; }
    }
  };
  walk(FILES_DIR);
  res.json({ size, files, folders });
});

filesRouter.post('/files/rename', (req, res) => {
  const from = resolveInside(FILES_DIR, req.body?.path);
  if (from === FILES_DIR) throw new HttpError(400, 'Ungültiger Pfad');
  const to = path.join(path.dirname(from), cleanName(req.body?.name));
  if (fs.existsSync(to)) throw new HttpError(409, 'Ein Eintrag mit diesem Namen existiert bereits');
  fs.renameSync(from, to);
  res.json({ ok: true });
});

filesRouter.delete('/files', (req, res) => {
  const target = resolveInside(FILES_DIR, req.query.path);
  if (target === FILES_DIR) throw new HttpError(400, 'Der Hauptordner kann nicht gelöscht werden');
  fs.rmSync(target, { recursive: true, force: true });
  res.json({ ok: true });
});

// ---------- Images embedded in docs ----------

const IMAGE_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg' };

const imageUpload = multer({
  storage: multer.diskStorage({
    destination: IMAGES_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + IMAGE_EXT[file.mimetype]),
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(IMAGE_EXT[file.mimetype] ? null : new HttpError(400, 'Nur Bilder (PNG, JPG, GIF, WebP, SVG) erlaubt'), true),
});

filesRouter.post('/images', imageUpload.single('file'), (req, res) => {
  if (!req.file) throw new HttpError(400, 'Keine Datei');
  res.json({ url: `/api/images/${req.file.filename}` });
});

// copy an image from the web so it keeps working when the original goes away
const MAX_IMPORT = 15 * 1024 * 1024;

export async function importImage(raw) {
  let url;
  try { url = new URL(String(raw || '').trim()); } catch { throw new HttpError(400, 'Ungültige Bild-URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, 'Nur http- und https-Adressen sind erlaubt');
  let r;
  try {
    r = await fetch(url, { headers: { 'User-Agent': 'HomelabPortal/1.0', Accept: 'image/*' }, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw new HttpError(502, `Bild konnte nicht geladen werden (${e.cause?.code || e.name})`);
  }
  if (!r.ok) throw new HttpError(502, `Bild konnte nicht geladen werden (HTTP ${r.status})`);
  const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!IMAGE_EXT[type]) throw new HttpError(400, 'Die Adresse liefert kein Bild (PNG, JPG, GIF, WebP, SVG). Kopiere die Bildadresse, nicht die Seitenadresse.');
  if (Number(r.headers.get('content-length')) > MAX_IMPORT) throw new HttpError(400, 'Das Bild ist größer als 15 MB');
  const chunks = [];
  let size = 0;
  for await (const chunk of r.body) {
    size += chunk.length;
    if (size > MAX_IMPORT) throw new HttpError(400, 'Das Bild ist größer als 15 MB');
    chunks.push(chunk);
  }
  const name = crypto.randomBytes(12).toString('hex') + IMAGE_EXT[type];
  fs.writeFileSync(path.join(IMAGES_DIR, name), Buffer.concat(chunks));
  return `/api/images/${name}`;
}

filesRouter.post('/images/import', ah(async (req, res) => {
  res.json({ url: await importImage(req.body?.url) });
}));

filesRouter.get('/images/:name', ah(async (req, res) => {
  if (!/^[a-f0-9]{24}\.(png|jpg|gif|webp|svg)$/.test(req.params.name)) throw new HttpError(404, 'Bild nicht gefunden');
  res.sendFile(path.join(IMAGES_DIR, req.params.name), {
    maxAge: '30d',
    immutable: true,
    headers: { 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" },
  });
}));
