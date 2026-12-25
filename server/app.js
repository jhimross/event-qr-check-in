import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { compose, createMailer, DEFAULT_MESSAGE, qrPng, validEmail } from './mail.js';
import { createFields } from './fields.js';
import { systemPrinters } from './printers.js';

const FIELDS = ['name', 'email', 'company', 'title'];
const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const newToken = () => {
  let out = '';
  while (out.length < 16) {
    // Reject bytes past the last full multiple so every character is equally likely.
    for (const b of randomBytes(24)) if (b < 240 && out.length < 16) out += ALPHABET[b % 30];
  }
  return out;
};
const clean = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const norm = (v) => clean(v).toLowerCase().replace(/\s+/g, ' ');
const matchKey = (a) => (a.email ? `e|${norm(a.email)}|${norm(a.name)}` : `n|${norm(a.name)}|${norm(a.company)}`);

function cleanAttendee(body) {
  const a = {};
  for (const f of FIELDS) a[f] = clean(body?.[f]);
  a.extra = {};
  if (body?.extra && typeof body.extra === 'object') {
    for (const [k, v] of Object.entries(body.extra).slice(0, 60)) {
      const key = clean(k, 80);
      if (key && key !== '__proto__') a.extra[key] = clean(v, 1000);
    }
  }
  return a;
}

/** Turns any Google Sheets link into its CSV download address, or null. */
export function sheetCsvUrl(input) {
  let u;
  try { u = new URL(String(input).trim()); } catch { return null; }
  if (u.hostname !== 'docs.google.com') return null;
  const m = u.pathname.match(/^\/spreadsheets\/(?:u\/\d+\/)?d\/(e\/)?([\w-]+)/);
  if (!m) return null;
  const gid = (u.hash + '&' + u.search.slice(1)).match(/gid=(\d+)/)?.[1];
  const base = `https://docs.google.com/spreadsheets/d/${m[1] ?? ''}${m[2]}`;
  return m[1]
    ? `${base}/pub?output=csv${gid ? `&single=true&gid=${gid}` : ''}`
    : `${base}/export?format=csv${gid ? `&gid=${gid}` : ''}`;
}

export function createApp({ dbPath, passcode = '', printers = systemPrinters, mail = {} }) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS attendees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      company TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      extra TEXT NOT NULL DEFAULT '{}',
      checked_in_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS print_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attendee_id INTEGER NOT NULL REFERENCES attendees(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  // Columns added after the first release.
  const columns = db.prepare('PRAGMA table_info(attendees)').all().map((c) => c.name);
  if (!columns.includes('emailed_at')) db.exec('ALTER TABLE attendees ADD COLUMN emailed_at TEXT');
  if (!columns.includes('email_error')) db.exec("ALTER TABLE attendees ADD COLUMN email_error TEXT NOT NULL DEFAULT ''");

  const row = (r) => r && {
    id: r.id, token: r.token, name: r.name, email: r.email, company: r.company, title: r.title,
    extra: JSON.parse(r.extra), checkedInAt: r.checked_in_at,
    emailedAt: r.emailed_at, emailError: r.email_error,
  };
  const all = () => db.prepare('SELECT * FROM attendees ORDER BY name COLLATE NOCASE, id').all().map(row);
  const byId = (id) => row(db.prepare('SELECT * FROM attendees WHERE id = ?').get(Number(id) || 0));
  const byToken = (t) => row(db.prepare('SELECT * FROM attendees WHERE token = ?').get(clean(t, 100).toUpperCase()));
  const getKv = (k, fallback) => {
    const r = db.prepare('SELECT value FROM kv WHERE key = ?').get(k);
    return r ? JSON.parse(r.value) : fallback;
  };
  const setKv = (k, v) =>
    db.prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));
  const insert = (a) => Number(db.prepare(
    'INSERT INTO attendees (token, name, email, company, title, extra, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(newToken(), a.name, a.email, a.company, a.title, JSON.stringify(a.extra), new Date().toISOString()).lastInsertRowid);
  const update = (id, a) => db.prepare(
    // A new address has not been sent its QR code yet.
    `UPDATE attendees SET name = ?1, emailed_at = CASE WHEN email = ?2 THEN emailed_at END,
      email_error = CASE WHEN email = ?2 THEN email_error ELSE '' END,
      email = ?2, company = ?3, title = ?4, extra = ?5 WHERE id = ?6`,
  ).run(a.name, a.email, a.company, a.title, JSON.stringify(a.extra), id);
  const settings = () => getKv('settings', { eventName: 'My event', sheetUrl: '' });

  const fields = createFields({ db, getKv, setKv });
  const publicSettings = () => ({ ...settings(), fields: fields.read() });
  // Fields already in use before they could be customized.
  fields.adopt(Object.fromEntries(all().flatMap((a) => Object.entries(a.extra))));

  const message = () => getKv('mail', DEFAULT_MESSAGE);
  const mailer = createMailer({
    ...mail,
    find: byId,
    onSent: (id, email) => db.prepare("UPDATE attendees SET emailed_at = ?, email_error = '' WHERE id = ? AND email = ?").run(new Date().toISOString(), id, email),
    onFailed: (id, error) => db.prepare('UPDATE attendees SET email_error = ? WHERE id = ?').run(error, id),
    build: async (a) => ({
      ...compose(message(), a, settings().eventName, 'cid:qr@checkin'),
      attachments: [{ filename: 'QR code.png', content: await qrPng(a.token), cid: 'qr@checkin' }],
    }),
  });

  const app = express();
  app.disable('x-powered-by');

  // Without a passcode the app only answers this computer. Anything arriving
  // through a tunnel or another hostname has to be protected by a passcode.
  app.use((req, res, next) => {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes((req.headers.host ?? '').replace(/:\d+$/, ''));
    if (!passcode && !local) {
      return res.status(403).send('Set ADMIN_PASSCODE before opening this app from another device.');
    }
    next();
  });
  app.use(express.json({ limit: '25mb' }));

  // ---- Public: an attendee's own QR page ----
  app.get('/api/ticket/:token', (req, res) => {
    const a = byToken(req.params.token);
    if (!a) return res.status(404).json({ error: 'This ticket link is not valid.' });
    res.json({ token: a.token, name: a.name, eventName: settings().eventName });
  });

  // ---- Organizer sign-in ----
  const secret = getKv('secret', null) ?? randomBytes(32).toString('hex');
  setKv('secret', secret);
  const session = createHmac('sha256', secret).update(passcode).digest('hex');
  const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
  const authed = (req) => !passcode ||
    (req.headers.cookie ?? '').split(/;\s*/).some((c) => c.startsWith('checkin_session=') && same(c.slice(16), session));
  let failures = [];

  app.get('/api/session', (req, res) => res.json({ authed: authed(req) }));
  app.post('/api/login', (req, res) => {
    failures = failures.filter((t) => t > Date.now() - 60_000);
    if (failures.length >= 10) return res.status(429).json({ error: 'Too many attempts. Wait a minute and try again.' });
    if (!passcode || !same(String(req.body?.passcode ?? ''), passcode)) {
      failures.push(Date.now());
      return res.status(401).json({ error: 'That passcode is not right.' });
    }
    const https = req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', `checkin_session=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${https ? '; Secure' : ''}`);
    res.json({ authed: true });
  });
  app.use('/api', (req, res, next) => (authed(req) ? next() : res.status(401).json({ error: 'Enter the passcode to continue.' })));

  // ---- Organizer API ----
  app.get('/api/state', (_req, res) => res.json({ attendees: all(), settings: publicSettings(), labelRev: getKv('labelRev', 0), label: getKv('label', null), printer: getKv('printer', null) }));
  // What open pages poll. The design can hold large pictures, so only its revision is sent.
  app.get('/api/sync', (_req, res) => res.json({
    attendees: all(), settings: publicSettings(), printer: getKv('printer', null), labelRev: getKv('labelRev', 0),
    mailJob: mailer.job(),
  }));
  app.get('/api/attendees', (_req, res) => res.json(all()));

  app.post('/api/attendees', (req, res) => {
    const a = cleanAttendee(req.body);
    if (!a.name) return res.status(400).json({ error: 'Enter a name.' });
    a.extra = fields.adopt(a.extra);
    res.status(201).json(byId(insert(a)));
  });
  app.put('/api/attendees/:id', (req, res) => {
    const a = cleanAttendee(req.body);
    if (!a.name) return res.status(400).json({ error: 'Enter a name.' });
    if (!byId(req.params.id)) return res.status(404).json({ error: 'That attendee was removed.' });
    a.extra = fields.adopt(a.extra);
    update(Number(req.params.id), a);
    res.json(byId(req.params.id));
  });
  app.post('/api/attendees/delete', (req, res) => {
    const del = db.prepare('DELETE FROM attendees WHERE id = ?');
    let removed = 0;
    db.exec('BEGIN');
    for (const id of Array.isArray(req.body?.ids) ? req.body.ids : []) removed += Number(del.run(Number(id) || 0).changes);
    db.exec('COMMIT');
    res.json({ removed });
  });

  app.post('/api/import', (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rows.length > 20_000) return res.status(400).json({ error: 'Import up to 20,000 rows at a time.' });
    const existing = new Map();
    for (const a of all()) {
      const k = matchKey(a);
      existing.set(k, [...(existing.get(k) ?? []), a]);
    }
    const result = { added: 0, updated: 0, skipped: 0 };
    db.exec('BEGIN');
    try {
      for (const raw of rows) {
        const a = cleanAttendee(raw);
        if (!a.name) { result.skipped++; continue; }
        a.extra = fields.adopt(a.extra);
        const k = matchKey(a);
        const list = existing.get(k) ?? [];
        // With no email, two equal rows may be two people: use each match once.
        const match = a.email ? list[0] : list.shift();
        if (match) {
          for (const f of FIELDS) a[f] ||= match[f];
          for (const [f, v] of Object.entries(match.extra)) a.extra[f] ||= v;
          update(match.id, a);
          Object.assign(match, a);
          result.updated++;
        } else {
          const id = insert(a);
          if (a.email) existing.set(k, [{ ...a, id }]);
          result.added++;
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    res.json(result);
  });

  app.post('/api/sheet', async (req, res) => {
    const url = sheetCsvUrl(req.body?.url ?? '');
    if (!url) return res.status(400).json({ error: 'Paste a Google Sheets link, starting with https://docs.google.com/spreadsheets/' });
    const blocked = 'Google would not share that sheet. In Google Sheets, choose Share, then set General access to "Anyone with the link", and try again.';
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!r.ok || !(r.headers.get('content-type') ?? '').includes('text/csv')) return res.status(400).json({ error: blocked });
      const csv = await r.text();
      setKv('settings', { ...settings(), sheetUrl: clean(req.body.url, 1000) });
      res.json({ csv });
    } catch {
      res.status(502).json({ error: 'Could not reach Google Sheets. Check the internet connection and try again.' });
    }
  });

  // ---- Emailing QR codes ----
  const SAMPLE = { token: 'SAMPLESAMPLE2345', name: 'Maria Santos', email: '', company: 'Northwind Studio', title: 'Product Designer', extra: {} };
  const cleanMessage = (b) => ({ subject: clean(b?.subject, 300), body: clean(b?.body, 10_000) });
  const mailState = () => ({ account: mailer.account(), message: message(), job: mailer.job() });
  app.get('/api/mail', (_req, res) => res.json(mailState()));
  app.put('/api/mail/account', async (req, res) => {
    try { await mailer.setAccount(req.body ?? {}); } catch (e) { return res.status(400).json({ error: e.message }); }
    res.json(mailState());
  });
  app.post('/api/mail/account/remove', (_req, res) => { mailer.removeAccount(); res.json(mailState()); });
  app.put('/api/mail/message', (req, res) => {
    const m = cleanMessage(req.body);
    if (!m.subject || !m.body) return res.status(400).json({ error: 'Write a subject and a message.' });
    setKv('mail', m);
    res.json(mailState());
  });
  app.post('/api/mail/preview', async (req, res) => {
    const a = byId(req.body?.id) ?? SAMPLE;
    const src = `data:image/png;base64,${(await qrPng(a.token)).toString('base64')}`;
    const { subject, html } = compose(cleanMessage(req.body), a, settings().eventName, src);
    res.json({ subject, html });
  });
  const needAccount = (res) => mailer.account() ? false : res.status(400).json({ error: 'Connect an email account on the Emails page first.' });
  app.post('/api/mail/test', async (req, res) => {
    if (needAccount(res)) return;
    try { await mailer.test({ ...(byId(req.body?.id) ?? SAMPLE), email: mailer.account().address }); } catch (e) { return res.status(502).json({ error: e.message }); }
    res.json({ to: mailer.account().address });
  });
  app.post('/api/mail/send', (req, res) => {
    if (needAccount(res)) return;
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((id) => validEmail(byId(id)?.email));
    if (!ids.length) return res.status(400).json({ error: 'None of these people have a valid email address.' });
    mailer.send(ids);
    res.json(mailer.job());
  });
  app.post('/api/mail/stop', (_req, res) => { mailer.stop(); res.json(mailer.job()); });

  app.post('/api/checkin', (req, res) => {
    const a = req.body?.id ? byId(req.body.id) : byToken(req.body?.token);
    if (!a) return res.status(404).json({ error: 'This QR code is not on the attendee list.' });
    // One statement decides the winner, so two doors scanning together can't both check in.
    const { changes } = db.prepare('UPDATE attendees SET checked_in_at = ? WHERE id = ? AND checked_in_at IS NULL')
      .run(new Date().toISOString(), a.id);
    res.json({ status: Number(changes) ? 'ok' : 'already', attendee: byId(a.id) });
  });
  app.post('/api/attendees/undo', (req, res) => {
    const undo = db.prepare('UPDATE attendees SET checked_in_at = NULL WHERE id = ? AND checked_in_at IS NOT NULL');
    let undone = 0;
    db.exec('BEGIN');
    for (const id of Array.isArray(req.body?.ids) ? req.body.ids : []) undone += Number(undo.run(Number(id) || 0).changes);
    db.exec('COMMIT');
    res.json({ undone });
  });
  app.post('/api/attendees/:id/undo', (req, res) => {
    db.prepare('UPDATE attendees SET checked_in_at = NULL WHERE id = ?').run(Number(req.params.id) || 0);
    const a = byId(req.params.id);
    a ? res.json(a) : res.status(404).json({ error: 'That attendee was removed.' });
  });

  // ---- Shared print queue: any device adds labels, a print station takes them ----
  let stationSeen = 0;
  const printStatus = () => ({
    online: Date.now() - stationSeen < 10_000,
    waiting: Number(db.prepare('SELECT COUNT(*) AS n FROM print_jobs').get().n),
  });
  app.get('/api/print', (_req, res) => res.json(printStatus()));
  app.post('/api/print', (req, res) => {
    const add = db.prepare('INSERT INTO print_jobs (attendee_id) SELECT id FROM attendees WHERE id = ?');
    db.exec('BEGIN');
    for (const id of Array.isArray(req.body?.ids) ? req.body.ids : []) add.run(Number(id) || 0);
    db.exec('COMMIT');
    res.json(printStatus());
  });
  app.post('/api/print/take', (_req, res) => {
    stationSeen = Date.now();
    // Deleting while reading hands each label to exactly one station.
    const jobs = db.prepare('DELETE FROM print_jobs WHERE id IN (SELECT id FROM print_jobs ORDER BY id LIMIT 50) RETURNING id, attendee_id').all();
    const attendees = jobs.sort((a, b) => a.id - b.id).map((j) => byId(j.attendee_id)).filter(Boolean);
    // The current design goes along, in case it was edited on another device.
    res.json({ attendees, ...(attendees.length ? { label: getKv('label', null), eventName: settings().eventName } : {}) });
  });
  app.post('/api/print/clear', (_req, res) => { db.exec('DELETE FROM print_jobs'); res.json(printStatus()); });

  // ---- Default printer: labels go straight to a printer on this computer ----
  app.get('/api/printers', async (_req, res) => res.json(await printers.list()));
  app.put('/api/printer', async (req, res) => {
    const b = req.body ?? {};
    if (!b.name) { setKv('printer', null); return res.json(null); }
    const p = (await printers.list()).find((x) => x.name === b.name);
    if (!p) return res.status(400).json({ error: 'That printer is no longer installed on this computer.' });
    const paper = p.papers.find((x) => x.id === b.paper);
    const size = { w: Number(b.w), h: Number(b.h) };
    if (b.paper === 'custom' ? !(size.w >= 10 && size.w <= 500 && size.h >= 10 && size.h <= 1000) : b.paper !== 'label' && !paper)
      return res.status(400).json({ error: 'Choose a paper size this printer supports.' });
    setKv('printer', {
      name: p.name, label: p.label, dpi: p.dpi, paper: b.paper,
      w: b.paper === 'label' ? null : paper?.w ?? size.w, h: b.paper === 'label' ? null : paper?.h ?? size.h,
      turn: [0, 90, 180, 270].includes(b.turn) ? b.turn : 'auto',
    });
    res.json(getKv('printer', null));
  });
  // Everything a device needs to draw a label, fetched fresh so an old tab can't print an old design.
  app.get('/api/design', (_req, res) => res.json({ label: getKv('label', null), labelRev: getKv('labelRev', 0), eventName: settings().eventName, printer: getKv('printer', null) }));
  app.post('/api/printer/print', express.raw({ type: 'application/pdf', limit: '80mb' }), async (req, res) => {
    const p = getKv('printer', null);
    if (!p) return res.status(400).json({ error: 'No default printer is set. Choose one on the Printer page.' });
    if (!Buffer.isBuffer(req.body) || req.body.subarray(0, 5).toString() !== '%PDF-') return res.status(400).json({ error: 'That label could not be read.' });
    const w = Number(req.query.w), h = Number(req.query.h);
    if (!(w >= 10 && w <= 1000 && h >= 10 && h <= 1000)) return res.status(400).json({ error: 'That paper size is not valid.' });
    const media = p.paper === 'label' || p.paper === 'custom' ? `Custom.${w}x${h}mm` : p.paper;
    try {
      await printers.print({ name: p.name, media, title: 'Name tags', pdf: req.body });
    } catch (e) {
      console.error('Printing failed:', e.message);
      return res.status(502).json({ error: `${p.label} did not accept the label. Check that it is on and connected.` });
    }
    res.json({ status: (await printers.list()).find((x) => x.name === p.name)?.status ?? 'ready' });
  });

  app.put('/api/label', (req, res) => {
    const l = req.body;
    if (!(l?.width > 0 && l?.height > 0 && Array.isArray(l.elements))) return res.status(400).json({ error: 'That label design is not valid.' });
    const labelRev = getKv('labelRev', 0) + 1;
    setKv('label', l);
    setKv('labelRev', labelRev);
    res.json({ labelRev });
  });
  app.put('/api/fields', (req, res) => {
    try { fields.save(req.body?.fields, req.body?.removed); } catch (e) { return res.status(400).json({ error: e.message }); }
    res.json(publicSettings());
  });
  app.put('/api/settings', (req, res) => {
    setKv('settings', { ...settings(), eventName: clean(req.body?.eventName, 200) || 'My event' });
    res.json(publicSettings());
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That is too large to save. Use smaller images.' });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'That request could not be read.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server.' });
  });
  return { app, db };
}
