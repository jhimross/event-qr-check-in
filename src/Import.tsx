import { useState } from 'react';
import { api, message, type Field } from './api';
import { useStore } from './store';
import { Modal } from './ui';

type Sheet = { name: string; rows: string[][] };

function guess(headers: string[], fields: Field[]) {
  const used = new Set<string>();
  const rules: [string, RegExp][] = [
    ['first', /^(first|given)[\s_-]*name$|^first$/i], ['last', /^(last|family|sur)[\s_-]*name$|^last$/i],
    ['name', /^(full|attendee|guest|participant)?[\s_-]*name$|^(attendee|guest|participant)$/i],
    ['email', /e-?mail/i], ['company', /company|organi[sz]ation|employer|business/i], ['title', /job|^title$|position|^role$|designation/i],
  ];
  const map = headers.map((h) => {
    if (!h) return 'skip';
    // The field's own name wins, then the usual names for it.
    const own = fields.find((f) => f.label.toLowerCase() === h.trim().toLowerCase());
    const mine = own && (own.builtIn ? own.key : `x:${own.key}`);
    const t = mine && !used.has(mine) ? mine : rules.find(([k, re]) => !used.has(k) && re.test(h.trim()))?.[0];
    if (!t) return 'extra';
    used.add(t);
    return t;
  });
  // "Student name", "Name on badge" and the like.
  const i = headers.findIndex((h, j) => map[j] === 'extra' && /name/i.test(h));
  if (i >= 0 && !['name', 'first', 'last'].some((k) => used.has(k))) map[i] = 'name';
  return map;
}

export function Import({ onClose }: { onClose: () => void }) {
  const { settings, setSettings, refresh, notify } = useStore();
  const [url, setUrl] = useState(settings.sheetUrl);
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [pick, setPick] = useState(0);
  const [map, setMap] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const builtIn = (k: string) => settings.fields.find((f) => f.builtIn && f.key === k)!.label;
  const TARGETS: [string, string][] = [
    ['name', builtIn('name') === 'Name' ? 'Full name' : builtIn('name')], ['first', 'First name'], ['last', 'Last name'],
    ['email', builtIn('email')], ['company', builtIn('company')], ['title', builtIn('title')],
    ...settings.fields.filter((f) => !f.builtIn).map((f): [string, string] => [`x:${f.key}`, f.label]),
    ['extra', 'Add as a new field'], ['skip', 'Leave out'],
  ];

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(message(e)); }
    setBusy(false);
  };
  const choose = (list: Sheet[], i: number) => { setSheets(list); setPick(i); setMap(guess(list[i].rows[0], settings.fields)); };
  const read = async (data: string | ArrayBuffer) => {
    const XLSX = await import('xlsx');
    let wb;
    // For CSV, keep the text as typed so phone numbers and dates are not reformatted.
    try { wb = typeof data === 'string' ? XLSX.read(data, { type: 'string', raw: true }) : XLSX.read(data); }
    catch { throw new Error('That file could not be read. Use an .xlsx, .xls, .ods or .csv file.'); }
    const list = wb.SheetNames.map((name) => {
      const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: false, defval: '', blankrows: false })
        .map((r) => Array.from(r, (c) => String(c ?? '').trim()));
      const width = Math.max(0, ...rows.map((r) => r.length));
      return { name, rows: rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')) };
    }).filter((s) => s.rows.length > 1);
    if (!list.length) throw new Error('No attendees found. The first row should be column headings, with one attendee per row below.');
    choose(list, 0);
  };

  if (!sheets) return (
    <Modal title="Import attendees" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); run(async () => {
        const { csv } = await api<{ csv: string }>('POST', '/sheet', { url });
        setSettings({ ...settings, sheetUrl: url });
        await read(csv);
      }); }}>
        <label>Google Sheets link
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/…" required />
        </label>
        <p className="hint">In Google Sheets, set Share → General access to “Anyone with the link”. Open the tab you want before copying the link.</p>
        <button className="primary" disabled={busy}>{busy ? 'Reading…' : 'Get sheet'}</button>
      </form>
      <p className="or">or</p>
      <label className="stack">Spreadsheet file (.xlsx, .xls, .ods, .csv)
        <input type="file" accept=".xlsx,.xls,.ods,.csv" disabled={busy} onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) run(async () => read(/\.csv$/i.test(f.name) ? await f.text() : await f.arrayBuffer()));
        }} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
    </Modal>
  );

  const [headers, ...rows] = sheets[pick].rows;
  const col = (k: string) => map.indexOf(k);
  const named = col('name') >= 0 || col('first') >= 0 || col('last') >= 0;
  const toAttendee = (r: string[]) => {
    const get = (k: string) => (col(k) >= 0 ? r[col(k)] : '');
    const extra: Record<string, string> = {};
    map.forEach((m, i) => { if (r[i] && (m === 'extra' || m.startsWith('x:'))) extra[m === 'extra' ? headers[i] || `Column ${i + 1}` : m.slice(2)] = r[i]; });
    return { name: get('name') || `${get('first')} ${get('last')}`.trim(), email: get('email'), company: get('company'), title: get('title'), extra };
  };
  const ready = rows.map(toAttendee).filter((a) => a.name);
  return (
    <Modal title="Match your columns" onClose={onClose} wide>
      {sheets.length > 1 && <label className="stack">Sheet
        <select value={pick} onChange={(e) => choose(sheets, +e.target.value)}>{sheets.map((s, i) => <option key={i} value={i}>{s.name}</option>)}</select>
      </label>}
      <div className="scroll"><table>
        <thead><tr><th>Column</th><th>First row</th><th>Import as</th></tr></thead>
        <tbody>{headers.map((h, i) => (
          <tr key={i}><td>{h || `Column ${i + 1}`}</td><td className="dim">{rows[0][i]}</td><td>
            <select aria-label={`Import ${h || `column ${i + 1}`} as`} value={map[i]} onChange={(e) => {
              const v = e.target.value;
              setMap(map.map((m, j) => (j === i ? v : m === v && v !== 'extra' && v !== 'skip' ? 'extra' : m)));
            }}>{TARGETS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
          </td></tr>
        ))}</tbody>
      </table></div>
      <p className="hint">New fields can be used on labels and changed later in Settings. People already on the list are updated and keep their QR code.
        {named && rows.length > ready.length && ` Rows left out because they have no name: ${rows.length - ready.length}.`}</p>
      {!named && <p className="error">Choose which column holds the name.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <footer><button onClick={() => { setSheets(null); setError(''); }}>Back</button>
        <button className="primary" disabled={busy || !named || !ready.length} onClick={() => run(async () => {
          const r = await api<{ added: number; updated: number }>('POST', '/import', { rows: ready });
          await refresh();
          notify(`${r.added} added, ${r.updated} updated.`);
          onClose();
        })}>{busy ? 'Importing…' : `Import ${ready.length} attendees`}</button></footer>
    </Modal>
  );
}
