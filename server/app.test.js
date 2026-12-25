import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBackup } from './backup.js';
import { createApp, sheetCsvUrl } from './app.js';
import { parsePpd, parsePrinters } from './printers.js';

async function start(t, passcode, printers) {
  const { app, db } = createApp({ dbPath: ':memory:', passcode, printers });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => { server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, headers: r.headers, body: await r.json() };
  };
  return { call, port: server.address().port };
}

test('checks in once, then reports already checked in', async (t) => {
  const { call } = await start(t);
  const { body: a } = await call('POST', '/api/attendees', { name: 'Ana Cruz' });
  const results = await Promise.all([1, 2, 3].map(() => call('POST', '/api/checkin', { token: a.token })));
  assert.deepEqual(results.map((r) => r.body.status).sort(), ['already', 'already', 'ok']);
  await call('POST', `/api/attendees/${a.id}/undo`);
  assert.equal((await call('POST', '/api/checkin', { token: a.token.toLowerCase() })).body.status, 'ok');
  assert.equal((await call('POST', '/api/checkin', { token: 'NOPE' })).status, 404);
});

test('undoes check-in for several people at once', async (t) => {
  const { call } = await start(t);
  const ids = [];
  for (const name of ['A', 'B', 'C']) ids.push((await call('POST', '/api/attendees', { name })).body.id);
  await call('POST', '/api/checkin', { id: ids[0] });
  await call('POST', '/api/checkin', { id: ids[1] });
  assert.deepEqual((await call('POST', '/api/attendees/undo', { ids: [ids[0], ids[2], 999] })).body, { undone: 1 });
  assert.deepEqual((await call('GET', '/api/attendees')).body.map((a) => !!a.checkedInAt), [false, true, false]);
});

test('backs up only after changes and keeps the newest copies', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'checkin-'));
  const { app: _app, db } = createApp({ dbPath: ':memory:' });
  t.after(() => { db.close(); rmSync(dir, { recursive: true }); });
  const backup = createBackup(db, dir, 2);
  assert.equal(backup(), null);
  const files = [];
  for (const name of ['A', 'B', 'C']) {
    db.prepare("INSERT INTO attendees (token, name, created_at) VALUES (?, ?, '')").run(name, name);
    files.push(path.basename(backup()));
    assert.equal(backup(), null);
    await new Promise((r) => setTimeout(r, 3));
  }
  assert.deepEqual(readdirSync(dir).sort(), files.slice(1));
  const copy = new DatabaseSync(path.join(dir, files[2]), { readOnly: true });
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM attendees').get().n, 3);
  copy.close();
});

test('design revision goes up with every save', async (t) => {
  const { call } = await start(t);
  const l = { width: 80, height: 50, elements: [] };
  assert.equal((await call('PUT', '/api/label', l)).body.labelRev, 1);
  assert.equal((await call('PUT', '/api/label', l)).body.labelRev, 2);
  assert.equal((await call('GET', '/api/sync')).body.labelRev, 2);
});

test('customizing fields carries data, label and email text along', async (t) => {
  const { call } = await start(t);
  await call('POST', '/api/import', { rows: [{ name: 'Ana', extra: { Meal: 'Vegan', Table: '7', Old: 'x' } }, { name: 'Ben', extra: { meal: 'Halal' } }] });
  await call('PUT', '/api/label', { width: 80, height: 50, elements: [{ type: 'text', text: '{{ meal }} {{table}}' }, { type: 'qr' }] });
  await call('PUT', '/api/mail/message', { subject: 's', body: 'You eat {{Meal}}' });
  let list = (await call('GET', '/api/state')).body.settings.fields;
  assert.deepEqual(list.map((f) => f.key).sort(), ['Meal', 'Old', 'Table', 'company', 'email', 'name', 'title']);
  const save = (fields, removed = []) => call('PUT', '/api/fields', { fields, removed });
  const edit = (key, patch) => list.map((f) => (f.key === key ? { ...f, ...patch } : f));

  assert.equal((await save(edit('Meal', { label: 'Table' }))).status, 400);
  assert.equal((await save(edit('Meal', { label: 'First Name' }))).status, 400);
  assert.equal((await save(edit('Meal', { type: 'select', options: [] }))).status, 400);

  // Swap two names, relabel a built-in, add one, remove one.
  const next = list.filter((f) => f.key !== 'Old').map((f) => ({ ...f, label: { Meal: 'Table', Table: 'Meal', company: 'Organization' }[f.key] ?? f.label }));
  const r = await save([...next, { key: null, label: 'Shirt', type: 'select', options: ['S', 'M', 'S'], show: true, required: true }], ['Old', 'name']);
  assert.equal(r.status, 200);
  list = r.body.fields;
  assert.deepEqual(list.find((f) => f.key === 'Shirt').options, ['S', 'M']);
  assert.equal(list.find((f) => f.key === 'company').label, 'Organization');
  assert.ok(list.some((f) => f.key === 'name') && !list.some((f) => f.key === 'Old'));
  const s = (await call('GET', '/api/state')).body;
  assert.deepEqual(s.attendees[0].extra, { Table: 'Vegan', Meal: '7' });
  assert.equal(s.label.elements[0].text, '{{Table}} {{Meal}}');
  assert.equal(s.labelRev, 2);
  assert.equal((await call('GET', '/api/mail')).body.message.body, 'You eat {{Table}}');

  // A field created elsewhere while editing survives a save that does not mention it.
  await call('POST', '/api/attendees', { name: 'Cy', extra: { Late: '1' } });
  assert.ok((await save(list)).body.fields.some((f) => f.key === 'Late'));
});

test('re-import updates people and keeps their QR and check-in', async (t) => {
  const { call } = await start(t);
  const rows = [
    { name: 'Ana Cruz', email: 'team@x.co', extra: { Meal: 'Vegan' } },
    { name: 'Ben Cruz', email: 'team@x.co' },
    { name: 'John Smith' }, { name: 'John Smith' },
    { name: '' },
  ];
  assert.deepEqual((await call('POST', '/api/import', { rows })).body, { added: 4, updated: 0, skipped: 1 });
  const before = (await call('GET', '/api/attendees')).body;
  await call('POST', '/api/checkin', { id: before[0].id });
  rows[0].company = 'Acme'; rows[0].extra = {};
  assert.deepEqual((await call('POST', '/api/import', { rows })).body, { added: 0, updated: 4, skipped: 1 });
  const after = (await call('GET', '/api/attendees')).body;
  assert.deepEqual(after.map((a) => a.token), before.map((a) => a.token));
  assert.equal(after[0].company, 'Acme');
  assert.equal(after[0].extra.Meal, 'Vegan');
  assert.ok(after[0].checkedInAt);
});

test('passcode protects everything except the ticket page', async (t) => {
  const { call } = await start(t, 'open-sesame');
  assert.equal((await call('GET', '/api/state')).status, 401);
  assert.equal((await call('POST', '/api/login', { passcode: 'x' })).status, 401);
  const ok = await call('POST', '/api/login', { passcode: 'open-sesame' });
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  const { body: a } = await call('POST', '/api/attendees', { name: 'Ana', email: 'a@x.co' }, { cookie });
  const ticket = await call('GET', `/api/ticket/${a.token}`);
  assert.deepEqual(ticket.body, { token: a.token, name: 'Ana', eventName: 'My event' });
});

test('print queue gives each label to one station, in order', async (t) => {
  const { call } = await start(t);
  const ids = [];
  for (const name of ['Zed', 'Ana', 'Ben']) ids.push((await call('POST', '/api/attendees', { name })).body.id);
  assert.deepEqual((await call('POST', '/api/print', { ids: [...ids, 999] })).body, { online: false, waiting: 3 });
  await call('POST', '/api/attendees/delete', { ids: [ids[2]] });
  const [a, b] = await Promise.all([call('POST', '/api/print/take', {}), call('POST', '/api/print/take', {})]);
  assert.deepEqual([...a.body.attendees, ...b.body.attendees].map((x) => x.name), ['Zed', 'Ana']);
  assert.deepEqual((await call('GET', '/api/print')).body, { online: true, waiting: 0 });
});

test('reads printers and their paper sizes', () => {
  const ppd = parsePpd('*DefaultResolution: 203dpi\n*CustomPageSize True: "x"\n*PaperDimension 4.00x3.00"/4.00x3.00": "288 216"\n*PaperDimension A4/A4<2E>x: "595.20 841.80"\n');
  assert.deepEqual(ppd, { custom: true, dpi: 203, papers: [{ id: '4.00x3.00"', label: '4.00x3.00"', w: 101.6, h: 76.2 }, { id: 'A4', label: 'A4.x', w: 210, h: 297 }] });
  const list = parsePrinters('printer A_1 is idle.  enabled\n\tDescription: Badge printer\n\tAlerts: offline-report\nprinter B disabled since x\n\tDescription: B\n');
  assert.deepEqual(list, [{ name: 'A_1', label: 'Badge printer', status: 'offline' }, { name: 'B', label: 'B', status: 'paused' }]);
});

test('prints to the default printer on the chosen paper', async (t) => {
  const sent = [];
  const printers = {
    list: async () => [{ name: 'P', label: 'Pal', status: 'ready', dpi: 203, custom: true, papers: [{ id: 'A6', label: 'A6', w: 105, h: 148 }] }],
    print: async (j) => { if (j.media === 'Custom.13x13mm') throw new Error('x'); sent.push([j.name, j.media]); },
  };
  const { call, port } = await start(t, '', printers);
  const pdf = async (q, body = '%PDF-1.4') => (await fetch(`http://127.0.0.1:${port}/api/printer/print?${q}`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body })).status;
  assert.equal(await pdf('w=90&h=55'), 400);
  assert.equal((await call('PUT', '/api/printer', { name: '-x', paper: 'label' })).status, 400);
  assert.equal((await call('PUT', '/api/printer', { name: 'P', paper: 'A9' })).status, 400);
  assert.equal((await call('PUT', '/api/printer', { name: 'P', paper: 'A6' })).body.w, 105);
  assert.equal(await pdf('w=105&h=148'), 200);
  await call('PUT', '/api/printer', { name: 'P', paper: 'label', turn: 90 });
  assert.equal(await pdf('w=90&h=55'), 200);
  assert.equal(await pdf('w=90;x&h=55'), 400);
  assert.equal(await pdf('w=90&h=55', 'nope'), 400);
  assert.equal(await pdf('w=13&h=13'), 502);
  assert.deepEqual(sent, [['P', 'A6'], ['P', 'Custom.90x55mm']]);
});

test('without a passcode, other hostnames are refused', async (t) => {
  const { port } = await start(t);
  const status = await new Promise((r) => http.get({ port, host: '127.0.0.1', path: '/api/state', headers: { host: 'evil.example' } }, (x) => { x.resume(); r(x.statusCode); }));
  assert.equal(status, 403);
});

test('understands Google Sheets links', () => {
  assert.equal(sheetCsvUrl('https://docs.google.com/spreadsheets/d/AbC-1/edit?gid=42#gid=42'), 'https://docs.google.com/spreadsheets/d/AbC-1/export?format=csv&gid=42');
  assert.equal(sheetCsvUrl('https://docs.google.com/spreadsheets/d/e/2PACX-9/pubhtml'), 'https://docs.google.com/spreadsheets/d/e/2PACX-9/pub?output=csv');
  assert.equal(sheetCsvUrl('https://evil.example/spreadsheets/d/AbC/edit'), null);
  assert.equal(sheetCsvUrl('hello'), null);
});
