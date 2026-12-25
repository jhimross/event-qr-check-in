import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import nodemailer from 'nodemailer';
import QRCode from 'qrcode';

export const DEFAULT_MESSAGE = {
  subject: 'Your QR code for {{event}}',
  body: "Hi {{first name}},\n\nYou're on the list for {{event}}. Show this QR code when you arrive, and we'll check you in and print your name tag.\n\nSave the picture to your phone before you leave, so it's ready at the door.\n\nSee you there!",
};
export const validEmail = (s) => /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/.test(s ?? '');

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function fill(text, a, eventName) {
  const [first, ...rest] = a.name.split(/\s+/);
  const data = new Map(Object.entries(a.extra ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  for (const [k, v] of Object.entries({
    name: a.name, 'first name': first, 'last name': rest.join(' '), company: a.company, title: a.title, email: a.email, event: eventName,
  })) data.set(k, v);
  return text.replace(/\{\{\s*(.*?)\s*\}\}/g, (_, k) => data.get(k.toLowerCase()) ?? '');
}

export function compose(message, a, eventName, qrSrc) {
  const subject = fill(message.subject, a, eventName).replace(/\s+/g, ' ').trim();
  const body = fill(message.body, a, eventName).trim();
  const paragraphs = body.split(/\n{2,}/).map((p) => `<p style="margin:0 0 16px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;padding:24px 12px;background:#f3f4f8;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#171a26">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:10px">
<tr><td style="padding:28px 28px 12px">${paragraphs}</td></tr>
<tr><td align="center" style="padding:0 28px 28px">
<img src="${qrSrc}" width="260" height="260" alt="Your check-in QR code" style="display:block;width:260px;height:260px">
<p style="margin:12px 0 0;font-size:20px;font-weight:bold">${esc(a.name)}</p>
<p style="margin:2px 0 0;color:#5b6072">${esc(eventName)}</p>
<p style="margin:12px 0 0;font-size:13px;color:#5b6072">If the picture does not show, open the attachment or give this code at the door: ${esc(a.token)}</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject, html, text: `${body}\n\n${a.name}\nYour QR code is attached. Check-in code: ${a.token}\n` };
}
export const qrPng = (token) => QRCode.toBuffer(token, { width: 780, margin: 3, errorCorrectionLevel: 'M' });

/** A failure that would hit every following email too, so sending should stop. */
const isGeneral = (e) =>
  ['EAUTH', 'ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ETLS', 'ECONNREFUSED', 'ENOAUTH'].includes(e.code) ||
  [421, 454].includes(e.responseCode) || /5\.4\.5|limit|quota|too many/i.test(e.response ?? '');

function explain(e, account) {
  const gmail = account.provider === 'gmail';
  if (e.code === 'EAUTH') return gmail
    ? 'Google did not accept that address and password. Use a 16-letter app password, not your normal Google password.'
    : 'The mail server did not accept that username and password.';
  if (/5\.4\.5|limit|quota|too many/i.test(e.response ?? '')) return 'Your email account reached its sending limit. Wait a day, then send to the people who are left.';
  if (isGeneral(e)) return `Could not connect to ${account.host}. Check the internet connection${gmail ? '' : ', server name and port'}, then try again.`;
  return (e.response || e.message || 'The email was refused.').slice(0, 300);
}

/**
 * Holds the mail account and sends one email at a time in the background.
 * The account lives in its own private file, so database backups never contain the password.
 */
export function createMailer({ file = null, delay = 1000, find, onSent, onFailed, build }) {
  let account = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  let queue = [];
  let job = { running: false, total: 0, sent: 0, failed: 0, error: '' };

  const transport = (a, pool = false) => nodemailer.createTransport({
    host: a.host, port: a.port, secure: a.port === 465,
    // Never send the password unencrypted, except to a mail server on this computer.
    requireTLS: a.port !== 465 && !['localhost', '127.0.0.1'].includes(a.host),
    auth: a.pass ? { user: a.user, pass: a.pass } : undefined,
    pool, maxConnections: 1, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  });
  const deliver = async (t, a) => t.sendMail({
    from: { name: account.fromName, address: account.address }, to: { name: a.name, address: a.email }, ...(await build(a)),
  });

  async function work() {
    const t = transport(account, true);
    try {
      while (queue.length && job.running) {
        const id = queue.shift();
        const a = find(id);
        if (!a || !validEmail(a.email)) { job.failed++; if (a) onFailed(id, 'This email address is not valid.'); continue; }
        try {
          await deliver(t, a);
          onSent(id, a.email); job.sent++;
        } catch (e) {
          if (isGeneral(e)) { job.error = explain(e, account); break; }
          onFailed(id, explain(e, account)); job.failed++;
        }
        if (queue.length) await new Promise((r) => setTimeout(r, delay));
      }
    } catch (e) {
      console.error(e);
      job.error = 'Sending stopped because of a problem on the server.';
    } finally { t.close(); queue = []; job.running = false; }
  }

  return {
    account: () => { if (!account) return null; const { pass: _pass, ...rest } = account; return rest; },
    job: () => ({ ...job }),
    async setAccount(input) {
      const gmail = input.provider !== 'other';
      const str = (v) => String(v ?? '').trim();
      const next = {
        provider: gmail ? 'gmail' : 'other', address: str(input.address), fromName: str(input.fromName).slice(0, 100),
        host: gmail ? 'smtp.gmail.com' : str(input.host), port: gmail ? 465 : Number(input.port) || 587,
        user: gmail ? str(input.address) : str(input.user) || str(input.address),
        pass: gmail ? str(input.pass).replace(/\s/g, '') : str(input.pass),
      };
      if (!validEmail(next.address)) throw new Error('Enter the email address to send from.');
      if (!/^[\w.-]+$/.test(next.host)) throw new Error('Enter the mail server name, like smtp.example.com.');
      if (!next.pass) {
        // Reuse the saved password only for the same account on the same server.
        if (!account || ['host', 'port', 'user'].some((k) => account[k] !== next[k])) throw new Error('Enter the password.');
        next.pass = account.pass;
      }
      const t = transport(next);
      try { await t.verify(); } catch (e) { throw new Error(explain(e, next)); } finally { t.close(); }
      account = next;
      if (file) { writeFileSync(file, JSON.stringify(account), { mode: 0o600 }); chmodSync(file, 0o600); }
    },
    removeAccount() { this.stop(); account = null; if (file) rmSync(file, { force: true }); },
    async test(a) {
      const t = transport(account);
      try { await deliver(t, a); } catch (e) { throw new Error(explain(e, account)); } finally { t.close(); }
    },
    send(ids) {
      const waiting = new Set(queue);
      const fresh = [...new Set(ids)].filter((id) => !waiting.has(id));
      if (!fresh.length) return;
      queue.push(...fresh);
      if (job.running) { job.total += fresh.length; return; }
      job = { running: true, total: fresh.length, sent: 0, failed: 0, error: '' };
      work();
    },
    /** The email being sent right now still goes out. */
    stop() { if (job.running) { job.total -= queue.length; queue = []; } },
  };
}
