import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { Image as ImageIcon, QrCode, Redo2, Square, Type, Undo2 } from 'lucide-react';
import { api, message } from './api';
import { DEFAULT_LABEL, FONTS, LabelView, newText, SAMPLE, type El, type Label, type TextEl } from './label';
import { useStore } from './store';

const SIZES: [string, number, number][] = [
  ['80 × 50 mm', 80, 50], ['90 × 55 mm', 90, 55], ['100 × 62 mm (Brother 62 mm roll)', 100, 62], ['101 × 54 mm (Dymo name badge)', 101, 54],
  ['89 × 36 mm (Dymo address)', 89, 36], ['4 × 3 in', 101.6, 76.2], ['4 × 6 in', 101.6, 152.4], ['2 × 1 in', 50.8, 25.4],
];
const uid = () => Math.random().toString(36).slice(2, 10);
const round = (n: number) => Math.round(n * 10) / 10;
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** Shrinks big pictures so the design stays quick to load and print. */
async function readImage(file: File): Promise<{ src: string; ratio: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error('That picture could not be opened. Use a PNG, JPG, WebP or SVG.'); });
    const w = img.naturalWidth || 1000, h = img.naturalHeight || 1000;
    const k = Math.min(1, 2000 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return { src: file.type === 'image/jpeg' ? c.toDataURL('image/jpeg', 0.9) : c.toDataURL('image/png'), ratio: w / h };
  } finally { URL.revokeObjectURL(url); }
}

function FileButton({ children, onImage }: { children: ReactNode; onImage: (i: { src: string; ratio: number }) => void }) {
  const { notify } = useStore();
  const ref = useRef<HTMLInputElement>(null);
  return <>
    <button onClick={() => ref.current!.click()}>{children}</button>
    <input ref={ref} type="file" accept="image/*" hidden onChange={async (e) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (f) try { onImage(await readImage(f)); } catch (err) { notify(message(err), true); }
    }} />
  </>;
}

function Num({ label, value, onChange, min = -500, max = 500 }: { label: string; value: number; onChange: (n: number) => void; min?: number; max?: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = parseFloat(text);
    if (Number.isFinite(n)) { const v = Math.min(max, Math.max(min, round(n))); setText(String(v)); if (v !== value) onChange(v); }
    else setText(String(value));
  };
  return <label>{label}<input inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} /></label>;
}

export function Designer() {
  const { label, setLabel, labelSync, attendees, settings, placeholders, print, notify } = useStore();
  const [sel, setSel] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState(0);
  const [save, setSave] = useState<'saved' | 'saving' | 'failed'>('saved');
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const [area, setArea] = useState({ w: 600, h: 400 });
  const areaRef = useRef<HTMLDivElement>(null);
  const live = useRef(label);
  live.current = label;
  const past = useRef<Label[]>([]);
  const future = useRef<Label[]>([]);
  const lastEdit = useRef({ key: '', at: 0 });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    try {
      const { labelRev } = await api<{ labelRev: number }>('PUT', '/label', live.current);
      labelSync.current.rev = Math.max(labelSync.current.rev, labelRev);
      if (!timer.current) { labelSync.current.dirty = false; setSave('saved'); }
    }
    catch (e) { setSave('failed'); notify(message(e), true); }
  }, [notify, labelSync]);
  const apply = useCallback((l: Label) => {
    labelSync.current.dirty = true;
    live.current = l; setLabel(l); setSave('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 500);
  }, [setLabel, flush, labelSync]);
  // Leaving the tab must not lose the last half second of edits.
  useEffect(() => () => { if (timer.current) flush(); }, [flush]);

  /** Edits sharing a key within a second (typing, nudging) undo as one step. */
  const edit = useCallback((next: Label, key = '') => {
    const now = Date.now();
    if (!key || key !== lastEdit.current.key || now - lastEdit.current.at > 1000) past.current = [...past.current.slice(-99), live.current];
    lastEdit.current = { key, at: now };
    future.current = [];
    apply(next);
  }, [apply]);
  const step = useCallback((from: typeof past, to: typeof past) => {
    const l = from.current.pop();
    if (!l) return;
    to.current.push(live.current);
    lastEdit.current = { key: '', at: 0 };
    apply(l);
  }, [apply]);

  const change = (id: string, patch: Partial<El>, key = '') =>
    edit({ ...live.current, elements: live.current.elements.map((e) => (e.id === id ? ({ ...e, ...patch } as El) : e)) }, key && id + key);
  const add = (el: El) => { edit({ ...live.current, elements: [...live.current.elements, el] }); setSel(el.id); };
  const remove = (id: string) => { edit({ ...live.current, elements: live.current.elements.filter((e) => e.id !== id) }); setSel(null); };
  const reorder = (id: string, by: number) => {
    const els = [...live.current.elements];
    const i = els.findIndex((e) => e.id === id), j = i + by;
    if (j < 0 || j >= els.length) return;
    [els[i], els[j]] = [els[j], els[i]];
    edit({ ...live.current, elements: els });
  };
  const resize = (width: number, height: number) => {
    const l = live.current, sx = width / l.width, sy = height / l.height, s = Math.min(sx, sy);
    edit({ ...l, width, height, elements: l.elements.map((e) => {
      const at = { x: round(e.x * sx), y: round(e.y * sy) };
      if (e.type === 'qr') return { ...e, ...at, w: round(e.w * s), h: round(e.h * s) };
      const box = { ...at, w: round(e.w * sx), h: Math.max(0.2, round(e.h * sy)) };
      return e.type === 'text' ? { ...e, ...box, size: round(e.size * s) } : { ...e, ...box };
    }) });
  };

  useEffect(() => {
    const o = new ResizeObserver(([e]) => setArea({ w: e.contentRect.width, h: e.contentRect.height }));
    o.observe(areaRef.current!);
    return () => o.disconnect();
  }, []);
  const scale = Math.max(1, Math.min(area.w / label.width, area.h / label.height));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, dialog')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? step(future, past) : step(past, future); return; }
      const el = live.current.elements.find((x) => x.id === sel);
      if (!el || e.metaKey || e.ctrlKey) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(el.id); }
      if (e.key === 'Escape') setSel(null);
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (d) { e.preventDefault(); const n = e.shiftKey ? 5 : 0.5; change(el.id, { x: round(el.x + d[0] * n), y: round(el.y + d[1] * n) }, 'nudge'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const drag = (e: RPointerEvent, el: El, handle: string) => {
    if (e.button) return;
    e.preventDefault(); e.stopPropagation();
    (document.activeElement as HTMLElement | null)?.blur?.();
    setSel(el.id);
    const start = live.current, x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const snap = (v: number, size: number, total: number): [number, number | undefined] => {
      const near = 5 / scale;
      for (const [offset, line] of [[size / 2, total / 2], [0, 0], [size, total]] as const)
        if (Math.abs(v + offset - line) < near) return [line - offset, line];
      return [v, undefined];
    };
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / scale, dy = (ev.clientY - y0) / scale;
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return;
      if (!moved) { moved = true; past.current = [...past.current.slice(-99), start]; future.current = []; lastEdit.current = { key: '', at: 0 }; }
      let { x, y, w, h } = el;
      if (!handle) {
        let gx, gy;
        [x, gx] = snap(x + dx, w, start.width);
        [y, gy] = snap(y + dy, h, start.height);
        setGuides({ x: gx, y: gy });
      } else {
        const min = el.type === 'rect' ? 0.2 : 2;
        if (handle.includes('e')) w = Math.max(min, w + dx);
        if (handle.includes('s')) h = Math.max(min, h + dy);
        if (handle.includes('w')) w = Math.max(min, w - dx);
        if (handle.includes('n')) h = Math.max(min, h - dy);
        if (el.type === 'qr') w = h = handle.length === 2 ? Math.max(w, h) : /[ew]/.test(handle) ? w : h;
        if (el.type === 'image' && handle.length === 2) h = w * (el.h / el.w);
        if (handle.includes('w')) x = el.x + el.w - w;
        if (handle.includes('n')) y = el.y + el.h - h;
      }
      const box = { x: round(x), y: round(y), w: round(w), h: round(h) };
      apply({ ...start, elements: start.elements.map((o) => (o.id === el.id ? { ...o, ...box } : o)) });
    };
    const up = () => {
      setGuides({});
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const preview = attendees.find((a) => a.id === previewId) ?? attendees[0] ?? SAMPLE;
  const chosen = label.elements.find((e) => e.id === sel);
  const describe = (e: El) => (e.type === 'text' ? e.text || 'Empty text' : { qr: 'QR code', image: 'Picture', rect: 'Shape' }[e.type]);
  const sizeIndex = SIZES.findIndex(([, w, h]) => w === label.width && h === label.height);

  return (
    <main className="designer">
      <aside aria-label="Add and arrange">
        <h3>Add</h3>
        <select aria-label="Add a placeholder" value="" onChange={(e) => add(newText(uid(), `{{${e.target.value}}}`))}>
          <option value="" disabled>Placeholder…</option>{placeholders.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        </select>
        <div className="grid2">
          <button onClick={() => add(newText(uid(), 'Your text'))}><Type size={16} />Text</button>
          <button onClick={() => add({ id: uid(), type: 'qr', x: 5, y: 5, w: 20, h: 20 })}><QrCode size={16} />QR code</button>
          <FileButton onImage={({ src, ratio }) => {
            const w = Math.min(label.width * 0.4, label.height * 0.5 * ratio);
            add({ id: uid(), type: 'image', src, x: 5, y: 5, w: round(w), h: round(w / ratio) });
          }}><ImageIcon size={16} />Picture</FileButton>
          <button onClick={() => add({ id: uid(), type: 'rect', x: 0, y: 0, w: label.width, h: 6, color: '#000000' })}><Square size={16} />Shape</button>
        </div>
        <h3>On this label</h3>
        <ul className="layers">{[...label.elements].reverse().map((e) => (
          <li key={e.id}><button className="quiet" aria-pressed={sel === e.id} onClick={() => setSel(e.id)}>{describe(e)}</button></li>
        ))}</ul>
      </aside>

      <section className="stage">
        <div className="bar">
          <button disabled={!past.current.length} onClick={() => step(past, future)}><Undo2 size={16} />Undo</button>
          <button disabled={!future.current.length} onClick={() => step(future, past)}><Redo2 size={16} />Redo</button>
          <span className="dim" role="status">{{ saved: 'Saved', saving: 'Saving…', failed: 'Not saved' }[save]}</span>
          {save === 'failed' && <button onClick={flush}>Save again</button>}
          <span className="grow" />
          <label className="inline">Preview as
            <select value={preview.id} onChange={(e) => setPreviewId(+e.target.value)}>
              {attendees.length ? attendees.map((a) => <option key={a.id} value={a.id}>{a.name}</option>) : <option value={0}>{SAMPLE.name} (sample)</option>}
            </select>
          </label>
          <button className="primary" onClick={() => print([preview], label)}>Print test label</button>
        </div>
        <div className="canvas" ref={areaRef} onPointerDown={() => setSel(null)}>
          <div className="sheet-wrap" style={{ width: label.width * scale, height: label.height * scale }}>
            <LabelView label={label} attendee={preview} eventName={settings.eventName} mm={`${scale}px`} />
            {label.elements.map((e) => (
              <div key={e.id} className={sel === e.id ? 'hit on' : 'hit'} onPointerDown={(ev) => drag(ev, e, '')}
                style={{ left: e.x * scale, top: e.y * scale, width: e.w * scale, height: e.h * scale }}>
                {sel === e.id && HANDLES.map((h) => <i key={h} className={`h ${h}`} onPointerDown={(ev) => drag(ev, e, h)} />)}
              </div>
            ))}
            {guides.x !== undefined && <div className="guide v" style={{ left: guides.x * scale }} />}
            {guides.y !== undefined && <div className="guide" style={{ top: guides.y * scale }} />}
          </div>
        </div>
      </section>

      <aside aria-label="Properties" key={sel ?? 'label'}>
        {!chosen ? <>
          <h3>Label</h3>
          <label>Size<select value={sizeIndex} onChange={(e) => { const s = SIZES[+e.target.value]; if (s) resize(s[1], s[2]); }}>
            {SIZES.map(([n], i) => <option key={n} value={i}>{n}</option>)}<option value={-1} disabled>Custom</option>
          </select></label>
          <div className="grid2">
            <Num label="Width (mm)" value={label.width} min={10} max={300} onChange={(n) => resize(n, label.height)} />
            <Num label="Height (mm)" value={label.height} min={10} max={300} onChange={(n) => resize(label.width, n)} />
          </div>
          <button onClick={() => resize(label.height, label.width)}>Turn sideways</button>
          <h3>Background</h3>
          <label>Color<input type="color" value={label.bg} onChange={(e) => edit({ ...label, bg: e.target.value }, 'bg')} /></label>
          <FileButton onImage={({ src }) => edit({ ...live.current, bgImage: src })}>{label.bgImage ? 'Replace background image' : 'Add background image'}</FileButton>
          {label.bgImage && <>
            <label>Image fit<select value={label.bgFit} onChange={(e) => edit({ ...label, bgFit: e.target.value as Label['bgFit'] })}>
              <option value="cover">Fill, crop edges</option><option value="contain">Show whole image</option><option value="fill">Stretch</option>
            </select></label>
            <button onClick={() => edit({ ...label, bgImage: null })}>Remove background image</button>
          </>}
          <button className="quiet danger" onClick={() => edit(DEFAULT_LABEL)}>Reset to the starter design</button>
        </> : <>
          <h3>{{ text: 'Text', qr: 'QR code', image: 'Picture', rect: 'Shape' }[chosen.type]}</h3>
          {chosen.type === 'text' && <TextProps el={chosen} placeholders={placeholders} change={(p, k) => change(chosen.id, p, k)} />}
          {chosen.type === 'rect' && <label>Color<input type="color" value={chosen.color} onChange={(e) => change(chosen.id, { color: e.target.value }, 'color')} /></label>}
          {chosen.type === 'image' && <FileButton onImage={({ src }) => change(chosen.id, { src })}>Replace picture</FileButton>}
          {chosen.type === 'qr' && chosen.w < 15 && <p className="hint">Codes under 15 mm can be hard to scan on a label printer.</p>}
          <h3>Position (mm)</h3>
          <div className="grid2">
            <Num label="Left" value={chosen.x} onChange={(x) => change(chosen.id, { x })} />
            <Num label="Top" value={chosen.y} onChange={(y) => change(chosen.id, { y })} />
            <Num label="Width" value={chosen.w} min={0.2} onChange={(w) => change(chosen.id, chosen.type === 'qr' ? { w, h: w } : { w })} />
            <Num label="Height" value={chosen.h} min={0.2} onChange={(h) => change(chosen.id, chosen.type === 'qr' ? { w: h, h } : { h })} />
            <button onClick={() => reorder(chosen.id, 1)}>Forward</button><button onClick={() => reorder(chosen.id, -1)}>Back</button>
            <button onClick={() => add({ ...chosen, id: uid(), x: chosen.x + 3, y: chosen.y + 3 })}>Duplicate</button>
            <button className="danger" onClick={() => remove(chosen.id)}>Delete</button>
          </div>
        </>}
      </aside>
    </main>
  );
}

function TextProps({ el, placeholders, change }: { el: TextEl; placeholders: { key: string; label: string }[]; change: (p: Partial<TextEl>, key?: string) => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  return <>
    <label>Content<textarea ref={area} rows={2} value={el.text} onChange={(e) => change({ text: e.target.value }, 'text')} /></label>
    <select aria-label="Insert a placeholder" value="" onChange={(e) => {
      const t = area.current!;
      change({ text: el.text.slice(0, t.selectionStart) + `{{${e.target.value}}}` + el.text.slice(t.selectionEnd) });
    }}><option value="" disabled>Insert placeholder…</option>{placeholders.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
    <label>Font<select value={el.font} onChange={(e) => change({ font: e.target.value })}>{Object.keys(FONTS).map((f) => <option key={f}>{f}</option>)}</select></label>
    <div className="grid2">
      <Num label="Size (pt)" value={el.size} min={4} max={300} onChange={(size) => change({ size })} />
      <label>Weight<select value={el.weight} onChange={(e) => change({ weight: +e.target.value })}>
        <option value={400}>Regular</option><option value={500}>Medium</option><option value={600}>Semibold</option><option value={700}>Bold</option><option value={800}>Extra bold</option>
      </select></label>
      <label>Align<select value={el.align} onChange={(e) => change({ align: e.target.value as TextEl['align'] })}><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></label>
      <label>Vertical<select value={el.valign} onChange={(e) => change({ valign: e.target.value as TextEl['valign'] })}><option value="top">Top</option><option value="middle">Middle</option><option value="bottom">Bottom</option></select></label>
    </div>
    <label>Color<input type="color" value={el.color} onChange={(e) => change({ color: e.target.value }, 'color')} /></label>
    <label className="check"><input type="checkbox" checked={el.fit} onChange={(e) => change({ fit: e.target.checked })} />Shrink long text to fit</label>
    <label className="check"><input type="checkbox" checked={el.upper} onChange={(e) => change({ upper: e.target.checked })} />All capitals</label>
  </>;
}
