import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { api, message, valueOf, type Field, type Settings } from './api';
import { useStore } from './store';
import { Modal } from './ui';

type Row = Omit<Field, 'key'> & { key: string | null; id: number; choices: string };

export function SettingsPage() {
  const { settings, setSettings, attendees, refresh, notify } = useStore();
  const nextId = useRef(0);
  const load = (list: Field[]): Row[] => list.map((f) => ({ ...f, id: nextId.current++, choices: f.options.join(', ') }));
  const [rows, setRows] = useState(() => load(settings.fields));
  const [removed, setRemoved] = useState<string[]>([]);
  const [asking, setAsking] = useState<Row | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  const change = (next: Row[]) => { setRows(next); setDirty(true); setError(''); };
  const patch = (id: number, p: Partial<Row>) => change(rows.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const move = (i: number, by: number) => { const next = [...rows]; [next[i], next[i + by]] = [next[i + by], next[i]]; change(next); };
  const reset = (list: Field[]) => { setRows(load(list)); setRemoved([]); setDirty(false); setError(''); };
  const filled = (r: Row) => attendees.filter((a) => r.key !== null && valueOf(a, r as Field)).length;
  const remove = (r: Row) => {
    if (r.key !== null) setRemoved([...removed, r.key]);
    change(rows.filter((x) => x.id !== r.id));
    setAsking(null);
  };
  const save = async () => {
    setBusy(true);
    try {
      const s = await api<Settings>('PUT', '/fields', {
        removed, fields: rows.map(({ id: _id, choices, ...f }) => ({ ...f, options: choices.split(/[,\n]/) })),
      });
      setSettings(s); reset(s.fields); await refresh(); notify('Fields saved.');
    } catch (e) { setError(message(e)); }
    setBusy(false);
  };

  return (
    <main className="page">
      <h1>Settings</h1>
      <section className="card">
        <div className="head"><div><h2>Attendee fields</h2><p className="dim">Choose what you keep for each person. Every field can go on labels and in emails.</p></div>
          <button onClick={() => change([...rows, { id: nextId.current++, key: null, label: '', builtIn: false, type: 'text', options: [], choices: '', required: false, show: true, list: false }])}><Plus size={16} />Add field</button></div>
        <div style={{ marginTop: 16 }}>{rows.map((r, i) => {
          const isName = r.builtIn && r.key === 'name', what = r.label || 'new field';
          return (
            <div key={r.id} className={r.show ? 'field' : 'field off'} role="group" aria-label={what}>
              <div className="order">
                <button className="quiet icon" aria-label={`Move ${what} up`} disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={16} /></button>
                <button className="quiet icon" aria-label={`Move ${what} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown size={16} /></button>
              </div>
              <input aria-label="Field name" placeholder="Field name, like Meal" value={r.label} maxLength={80} autoFocus={r.key === null} onChange={(e) => patch(r.id, { label: e.target.value })} />
              <select aria-label={`Type of ${what}`} value={r.type} disabled={r.builtIn && (r.key === 'name' || r.key === 'email')} onChange={(e) => patch(r.id, { type: e.target.value as Row['type'] })}>
                <option value="text">Text</option><option value="select">Dropdown</option></select>
              <div className="flags">
                <label className="check"><input type="checkbox" checked={r.show} disabled={isName} onChange={(e) => patch(r.id, { show: e.target.checked })} />Use</label>
                <label className="check"><input type="checkbox" checked={r.required && r.show} disabled={isName || !r.show} onChange={(e) => patch(r.id, { required: e.target.checked })} />Required</label>
                <label className="check"><input type="checkbox" checked={r.list && r.show} disabled={isName || !r.show} onChange={(e) => patch(r.id, { list: e.target.checked })} />In list</label>
              </div>
              {r.builtIn ? <span /> : <button className="quiet icon remove" title="Remove" aria-label={`Remove ${what}`} onClick={() => (filled(r) ? setAsking(r) : remove(r))}><Trash2 size={17} /></button>}
              {r.type === 'select' && <label className="choices">Choices, separated by commas<input value={r.choices} placeholder="Regular, Vegetarian, Halal" onChange={(e) => patch(r.id, { choices: e.target.value })} /></label>}
            </div>
          );
        })}</div>
        <p className="hint" style={{ margin: '12px 0' }}>Turn off “Use” to hide a field but keep its data. Name, Email, Company and Job title can be renamed or hidden, but not removed. The name is always needed.</p>
        {(dirty || error) && <div className="savebar">
          <button className="primary" disabled={busy} onClick={save}>Save changes</button><button disabled={busy} onClick={() => reset(settings.fields)}>Discard</button>
          {error ? <span className="error" role="alert">{error}</span> : <span className="dim">Not saved yet</span>}</div>}
      </section>
      {asking && <Modal title={`Remove ${asking.label}?`} onClose={() => setAsking(null)}>
        <p>When you save, what was entered in this field will be deleted. People with something filled in: {filled(asking)}. To keep the data, turn off “Use” instead.</p>
        <footer><button onClick={() => setAsking(null)}>Cancel</button><button className="primary danger" onClick={() => remove(asking)}>Remove field</button></footer>
      </Modal>}
    </main>
  );
}
