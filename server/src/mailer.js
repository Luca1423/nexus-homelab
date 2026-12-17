import nodemailer from 'nodemailer';
import { getSetting } from './db.js';
import { HttpError } from './util.js';

export const SMTP_DEFAULTS = { host: '', port: 587, secure: false, user: '', pass: '', from: '', to: '' };

export async function sendMail(subject, text, override) {
  const s = override || getSetting('smtp', SMTP_DEFAULTS);
  if (!s.host || !s.to) throw new HttpError(400, 'SMTP-Server und Empfänger müssen eingetragen sein');
  const transport = nodemailer.createTransport({
    host: s.host,
    port: Number(s.port) || 587,
    secure: Boolean(s.secure),
    auth: s.user ? { user: s.user, pass: s.pass } : undefined,
    connectionTimeout: 10000,
  });
  await transport.sendMail({ from: s.from || s.user, to: s.to, subject, text });
}
