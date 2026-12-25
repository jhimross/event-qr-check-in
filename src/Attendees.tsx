import { useState } from 'react';
import { ArrowDown, ArrowUp, Download, FileDown, Mail, Pencil, Plus, Printer, QrCode, Search, Upload } from 'lucide-react';
import { api, message, valueOf, type Attendee } from './api';
import { AttendeeForm } from './AttendeeForm';
import { hasEmail, MailProgress, SendDialog } from './Emails';
import { Import } from './Import';
import { download, safeName, ticketPng } from './qr';
import { useStore } from './store';
import { Modal, Qr } from './ui';

type Open = { kind: 'add' | 'import' } | { kind: 'edit' | 'qr'; a: Attendee } | { kind: 'delete' | 'undo' | 'email'; list: Attendee[] } | null;
const link = (a: Attendee) => `${location.origin}/ticket/${a.token}`;
const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
export const time = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const matches = (a: Attendee, q: string) => {
  const hay = [a.name, a.email, a.company, a.title, ...Object.values(a.extra)].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
};

export function Attendees() {
  const { attendees, settings, refresh, print, notify, mailJob } = useStore();
  const [q, setQ] = useState('');
  const [show, setShow] = useState('all');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<Open>(null);
  const [zip, setZip] = useState('');
  // Long lists are drawn a part at a time to stay quick on phones.
  const [limit, setLimit] = useState(200);
  const close = () => setOpen(null);

  const views: [string, string, (a: Attendee) => boolean][] = [
    ['all', 'Everyone', () => true],
    ['out', 'Not checked in', (a) => !a.checkedInAt],
    ['in', 'Checked in', (a) => !!a.checkedInAt],
    ['unsent', 'QR not emailed', (a) => !a.emailedAt],
  ];
  const view = views.find(([k]) => k === show)![2];
  const [sort, setSort] = useState<{ by: string; desc: boolean }>({ by: 'name', desc: false });
  const { fields } = settings;
  const nameField = fields.find((f) => f.builtIn && f.key === 'name')!;
  const titleField = fields.find((f) => f.builtIn && f.key === 'title')!;
  // The job title sits under the name, so it needs no column.
  const columns = fields.filter((f) => f.show && f.list && f !== nameField && f !== titleField);
  const sortField = fields.find((f) => f.key === sort.by);
  const sortValue = (a: Attendee) => (sort.by === 'checkedInAt' ? a.checkedInAt ?? '' : sortField ? valueOf(a, sortField) : a.name);
  const list = attendees.filter((a) => matches(a, q) && view(a)).sort((a, b) => {
    const x = sortValue(a), y = sortValue(b);
    // Blanks stay at the end whichever way the list is sorted.
    if (!x || !y) return x ? -1 : y ? 1 : a.name.localeCompare(b.name);
    return (sort.desc ? -1 : 1) * x.localeCompare(y, undefined, { numeric: true }) || a.name.localeCompare(b.name);
  });
  const heading = (by: string, text: string, wide = false) => (
    <th key={by} className={wide ? 'wide' : ''} aria-sort={sort.by === by ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
      <button className="sort" onClick={() => setSort({ by, desc: sort.by === by ? !sort.desc : by === 'checkedInAt' })}>
        {text}{sort.by === by && (sort.desc ? <ArrowDown size={14} /> : <ArrowUp size={14} />)}</button></th>
  );
  const selected = attendees.filter((a) => picked.has(a.id));
  const arrived = selected.filter((a) => a.checkedInAt);
  const target = selected.length ? selected : list;
  const allPicked = list.length > 0 && list.every((a) => picked.has(a.id));

  const saveZip = async () => {
    try {
      const { zipSync } = await import('fflate');
      const files: Record<string, Uint8Array> = {};
      for (const [i, a] of target.entries()) {
        setZip(`Making ${i + 1} of ${target.length}…`);
        const png = await ticketPng(a.token, a.name, settings.eventName);
        let name = safeName(a.name);
        if (`${name}.png` in files) name += ` ${a.id}`;
        files[`${name}.png`] = new Uint8Array(await png.arrayBuffer());
      }
      download(new Blob([zipSync(files, { level: 0 }) as BlobPart]), `${safeName(settings.eventName)} QR codes.zip`);
    } catch (e) { notify(message(e), true); }
    setZip('');
  };
  const saveCsv = () => {
    // A leading apostrophe stops spreadsheets from running a cell as a formula.
    const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replaceAll('"', '""')}"`;
    const rows = [[...fields.map((f) => f.label), 'Checked in at', 'QR code', 'QR link'],
      ...target.map((a) => [...fields.map((f) => valueOf(a, f)), a.checkedInAt ? new Date(a.checkedInAt).toLocaleString() : '', a.token, link(a)])];
    download(new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }), `${safeName(settings.eventName)} attendees.csv`);
  };

  return (
    <main className="page">
      <div className="head"><h1>Attendees</h1>{attendees.length > 0 && <div className="bar">
        <button onClick={() => setOpen({ kind: 'import' })}><Upload size={16} />Import</button>
        <button className="primary" onClick={() => setOpen({ kind: 'add' })}><Plus size={16} />Add attendee</button>
      </div>}</div>
      {mailJob?.running && <MailProgress />}
      {attendees.length === 0 ? (
        <div className="empty"><h2>No attendees yet</h2><p>Import a Google Sheet or spreadsheet, or add people one at a time. Each person gets their own QR code.</p>
          <div className="bar"><button className="primary" onClick={() => setOpen({ kind: 'import' })}><Upload size={16} />Import a list</button><button onClick={() => setOpen({ kind: 'add' })}><Plus size={16} />Add one person</button></div></div>
      ) : (
        <>
          <div className="bar">
            <div className="search"><Search size={17} aria-hidden /><input type="search" placeholder="Search name, email or company" aria-label="Search attendees" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <div className="views" role="group" aria-label="Show">{views.map(([k, name, test]) => (
              <button key={k} aria-pressed={show === k} onClick={() => setShow(k)}>{name} <span>{attendees.filter(test).length}</span></button>
            ))}</div>
          </div>
          <div className={selected.length ? 'bar sub picked' : 'bar sub'}>
            <span>{selected.length ? `${selected.length} selected` : `${list.length} shown`}</span>
            <button className="quiet" disabled={!target.length} onClick={() => print(target)}><Printer size={16} />Print labels</button>
            <button className="quiet" disabled={!target.length || !!zip} onClick={saveZip}><Download size={16} />{zip || 'Download QR codes'}</button>
            <button className="quiet" disabled={!target.length} onClick={saveCsv}><FileDown size={16} />Export CSV</button>
            <button className="quiet" disabled={!target.some(hasEmail)} onClick={() => setOpen({ kind: 'email', list: target })}><Mail size={16} />Email QR codes</button>
            {selected.length > 0 && <>
              {arrived.length > 0 && <button className="quiet" onClick={() => setOpen({ kind: 'undo', list: arrived })}>Undo check-in</button>}
              <button className="quiet danger" onClick={() => setOpen({ kind: 'delete', list: selected })}>Delete</button>
              <button className="quiet" onClick={() => setPicked(new Set())}>Clear selection</button>
            </>}
          </div>
          <div className="scroll sheet"><table>
            <thead><tr>
              <th className="tick"><input type="checkbox" aria-label="Select all shown" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(list.map((a) => a.id)))} /></th>
              {heading('name', nameField.label)}{columns.map((f) => heading(f.key, f.label, true))}{heading('checkedInAt', 'Checked in')}<th><span className="sr">Actions</span></th>
            </tr></thead>
            <tbody>{list.slice(0, limit).map((a) => (
              <tr key={a.id} className={picked.has(a.id) ? 'on' : ''}>
                <td className="tick"><input type="checkbox" aria-label={`Select ${a.name}`} checked={picked.has(a.id)} onChange={() => {
                  const next = new Set(picked);
                  next.delete(a.id) || next.add(a.id);
                  setPicked(next);
                }} /></td>
                <td><b>{a.name}</b>{titleField.show && titleField.list && a.title && <div className="dim">{a.title}</div>}{columns.some((f) => f.key === 'company') && <div className="only-phone dim">{a.company}</div>}{a.emailError && <div className="only-phone mail error">QR could not be sent</div>}</td>
                {columns.map((f) => f.key !== 'email' ? <td key={f.key} className="wide">{valueOf(a, f)}</td> : <td key="email" className="wide">{a.email || <span className="dim">None</span>}<div className={a.emailError ? 'mail error' : 'mail dim'} title={a.emailError || undefined}>
                  {a.emailError ? 'QR could not be sent' : a.emailedAt ? `QR sent ${time(a.emailedAt)}` : ''}</div></td>)}
                <td>{a.checkedInAt ? <span className="in"><i />{time(a.checkedInAt)} <button className="quiet" aria-label={`Undo check-in for ${a.name}`} onClick={() => setOpen({ kind: 'undo', list: [a] })}>Undo</button></span> : <span className="dim">Not yet</span>}</td>
                <td className="actions">
                  <button className="quiet icon" title="QR code" aria-label={`QR code for ${a.name}`} onClick={() => setOpen({ kind: 'qr', a })}><QrCode size={18} /></button>
                  <button className="quiet icon" title="Print label" aria-label={`Print label for ${a.name}`} onClick={() => print([a])}><Printer size={18} /></button>
                  <button className="quiet icon edit" title="Edit" aria-label={`Edit ${a.name}`} onClick={() => setOpen({ kind: 'edit', a })}><Pencil size={18} /></button>
                </td>
              </tr>
            ))}</tbody>
          </table>{!list.length && <p className="empty">Nobody here matches.</p>}</div>
          {list.length > limit && <button onClick={() => setLimit(limit + 500)}>Show more ({list.length - limit} left)</button>}
        </>
      )}

      {open?.kind === 'import' && <Import onClose={close} />}
      {open?.kind === 'add' && <AttendeeForm title="Add attendee" action="Add attendee" onClose={close} onSaved={(a) => setOpen({ kind: 'qr', a })} />}
      {open?.kind === 'edit' && <AttendeeForm attendee={open.a} title="Edit attendee" action="Save" onClose={close} onSaved={close} />}
      {open?.kind === 'qr' && (
        <Modal title={open.a.name} onClose={close}>
          <Qr token={open.a.token} label={`QR code for ${open.a.name}`} />
          <footer className="center-row">
            <button onClick={async () => {
              try { await navigator.clipboard.writeText(link(open.a)); notify(isLocal ? 'Link copied. It only opens on this computer until you put the app online.' : 'Link copied.'); }
              catch { notify('The browser blocked copying.', true); }
            }}>Copy link</button>
            <button onClick={() => setOpen({ kind: 'edit', a: open.a })}>Edit</button>
            {hasEmail(open.a) && <button onClick={() => setOpen({ kind: 'email', list: [open.a] })}>Email it</button>}
            {open.a.checkedInAt && <button onClick={() => setOpen({ kind: 'undo', list: [open.a] })}>Undo check-in</button>}
            <button className="primary" onClick={async () => download(await ticketPng(open.a.token, open.a.name, settings.eventName), `${safeName(open.a.name)} QR.png`)}>Save as picture</button>
          </footer>
        </Modal>
      )}
      {open?.kind === 'email' && <SendDialog list={open.list} onClose={close} />}
      {open?.kind === 'undo' && (
        <Modal title={`Undo check-in for ${open.list.length === 1 ? open.list[0].name : `${open.list.length} people`}?`} onClose={close}>
          <p>They go back to “Not yet” and their arrival time is removed. Their QR code still works, so they can check in again.</p>
          <footer><button onClick={close}>Cancel</button><button className="primary" onClick={async () => {
            try {
              const r = await api<{ undone: number }>('POST', '/attendees/undo', { ids: open.list.map((a) => a.id) });
              await refresh(); setPicked(new Set()); close();
              notify(r.undone === 1 ? 'Check-in undone.' : `Check-in undone for ${r.undone} people.`);
            } catch (e) { notify(message(e), true); }
          }}>Undo check-in</button></footer>
        </Modal>
      )}
      {open?.kind === 'delete' && (
        <Modal title={`Delete ${open.list.length === 1 ? open.list[0].name : `${open.list.length} attendees`}?`} onClose={close}>
          <p>Their QR codes will stop working. This cannot be undone.</p>
          <footer><button onClick={close}>Cancel</button><button className="primary danger" onClick={async () => {
            try { await api('POST', '/attendees/delete', { ids: open.list.map((a) => a.id) }); setPicked(new Set()); await refresh(); close(); }
            catch (e) { notify(message(e), true); }
          }}>Delete</button></footer>
        </Modal>
      )}
    </main>
  );
}
