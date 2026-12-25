import { useEffect, useState } from 'react';
import { api, message, type PrinterConfig } from './api';
import { place } from './direct';
import { LabelView, SAMPLE } from './label';
import { useStore } from './store';

type Printer = {
  name: string; label: string; status: 'ready' | 'paused' | 'offline'; isDefault: boolean; custom: boolean; dpi: number;
  papers: { id: string; label: string; w: number; h: number }[];
};
const mm = (n: number) => +n.toFixed(1);

export function PrinterPage() {
  const { printer, setPrinter, setPrintMode, printMode, label, settings, attendees, print, notify } = useStore();
  const [list, setList] = useState<Printer[] | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState(printer?.name ?? '');
  const [paper, setPaper] = useState(printer?.paper ?? 'custom');
  const [w, setW] = useState(String(printer?.w ?? 80));
  const [h, setH] = useState(String(printer?.h ?? 50));
  const [turn, setTurn] = useState<PrinterConfig['turn']>(printer?.turn ?? 'auto');
  const [busy, setBusy] = useState(false);

  const load = () => { setError(''); api<Printer[]>('GET', '/printers').then(setList, (e) => setError(message(e))); };
  useEffect(load, []);

  const p = list?.find((x) => x.name === name);
  const named = p?.papers.find((x) => x.id === paper);
  const size = paper === 'label' ? { w: null, h: null } : named ? { w: named.w, h: named.h } : { w: parseFloat(w) || null, h: parseFloat(h) || null };
  const spot = place(label, { paper, turn, ...size });
  const changed = name !== (printer?.name ?? '') || (!!name && !!printer &&
    (paper !== printer.paper || turn !== printer.turn || (paper === 'custom' && (size.w !== printer.w || size.h !== printer.h))));

  const pickPrinter = (n: string) => {
    setName(n);
    const next = list?.find((x) => x.name === n);
    if (next && !(next.custom && (paper === 'label' || paper === 'custom')) && !next.papers.some((x) => x.id === paper))
      setPaper(next.custom ? 'label' : next.papers[0]?.id ?? 'label');
  };
  const save = async () => {
    setBusy(true);
    try {
      const c = await api<PrinterConfig | null>('PUT', '/printer', name ? { name, paper, turn, ...size } : {});
      setPrinter(c);
      setPrintMode(c ? 'direct' : 'here');
      notify(c ? `Labels now print on ${c.label}.` : 'Labels now use the print dialog.');
    } catch (e) { notify(message(e), true); }
    setBusy(false);
  };

  const zoom = Math.min(420 / spot.paper.w, 420 / spot.paper.h);
  return (
    <main className="page printer">
      <h1>Printer</h1>
      <section className="stack">
        {error && <p className="error" role="alert">{error}</p>}
        {list?.length === 0 && <p className="hint">No printers were found on the computer running this app. Add one in its system settings, then refresh.</p>}
        <label>Default printer
          <select value={name} disabled={!list} onChange={(e) => pickPrinter(e.target.value)}>
            <option value="">Ask each time (print dialog)</option>
            {list?.map((x) => <option key={x.name} value={x.name}>{x.label}{x.isDefault ? ' (system default)' : ''}{x.status !== 'ready' ? `, ${x.status}` : ''}</option>)}
            {list && name && !p && <option value={name}>{printer?.label ?? name}, not found</option>}
          </select>
        </label>
        {p && <>
          <label>Paper size
            <select value={paper} onChange={(e) => setPaper(e.target.value)}>
              {p.custom && <option value="label">Same as the label design ({mm(label.width)} × {mm(label.height)} mm)</option>}
              {p.custom && <option value="custom">Custom size…</option>}
              <optgroup label="Sizes from the printer">
                {p.papers.map((x) => <option key={x.id} value={x.id}>{x.label} ({x.w} × {x.h} mm)</option>)}
              </optgroup>
            </select>
          </label>
          {paper === 'custom' && <div className="grid2">
            <label>Width (mm)<input inputMode="decimal" value={w} onChange={(e) => setW(e.target.value)} /></label>
            <label>Height (mm)<input inputMode="decimal" value={h} onChange={(e) => setH(e.target.value)} /></label>
          </div>}
          <label>Turn the label
            <select value={turn} onChange={(e) => setTurn(e.target.value === 'auto' ? 'auto' : (+e.target.value as 0))}>
              <option value="auto">Only if needed to fit</option><option value={0}>Never</option>
              <option value={90}>90° right</option><option value={180}>Upside down</option><option value={270}>90° left</option>
            </select>
          </label>
        </>}
        <button className="primary" disabled={busy || !list || !changed || (!!name && !p)} onClick={save}>Save</button>
        <button disabled={changed || !printer} onClick={() => print([attendees[0] ?? SAMPLE])}>Print test label</button>
        <button className="quiet" onClick={load}>Refresh printers</button>
        {printer && !changed && printMode !== 'direct' && <p className="hint">This device is set to print another way. Change it on Check-in, under “Labels from this device”.</p>}
      </section>
      {p && <section className="paper-area">
        <div className="paper" style={{ width: spot.paper.w * zoom, height: spot.paper.h * zoom }}>
          <div className="placed" style={{ transform: `translate(-50%, -50%) rotate(${spot.turn}deg)` }}>
            <LabelView label={label} attendee={attendees[0] ?? SAMPLE} eventName={settings.eventName} mm={`${zoom * spot.scale}px`} />
          </div>
        </div>
        <p className="hint">Paper: {mm(spot.paper.w)} × {mm(spot.paper.h)} mm. {spot.scale < 1
          ? `The label is too big for this paper, so it prints at ${Math.round(spot.scale * 100)}%. To print it full size, change the size in Label design.`
          : 'The label prints at its real size.'}</p>
      </section>}
    </main>
  );
}
