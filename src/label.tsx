import { memo, useMemo, type CSSProperties } from 'react';
import type { Attendee } from './api';
import { qrPath } from './qr';

type Box = { id: string; x: number; y: number; w: number; h: number };
export type TextEl = Box & {
  type: 'text'; text: string; size: number; font: string; weight: number; color: string;
  align: 'left' | 'center' | 'right'; valign: 'top' | 'middle' | 'bottom'; upper: boolean; fit: boolean;
};
export type El = TextEl | (Box & { type: 'qr' }) | (Box & { type: 'image'; src: string }) | (Box & { type: 'rect'; color: string });
/** All positions are in millimetres; text sizes are in points. */
export type Label = {
  width: number; height: number; bg: string; bgImage: string | null; bgFit: 'cover' | 'contain' | 'fill'; elements: El[];
};

export const FONTS: Record<string, string> = {
  Archivo: '"Archivo Variable", sans-serif',
  Arial: 'Arial, Helvetica, sans-serif',
  Georgia: 'Georgia, serif',
  'Times New Roman': '"Times New Roman", Times, serif',
  Verdana: 'Verdana, sans-serif',
  'Courier New': '"Courier New", monospace',
};

const text = (id: string, t: string, x: number, y: number, w: number, h: number, size: number, more: Partial<TextEl> = {}): TextEl => ({
  id, type: 'text', text: t, x, y, w, h, size, font: 'Archivo', weight: 700, color: '#000000',
  align: 'left', valign: 'middle', upper: false, fit: true, ...more,
});
export const newText = (id: string, t: string) => text(id, t, 5, 5, 50, 10, 18);

export const DEFAULT_LABEL: Label = {
  width: 80, height: 50, bg: '#ffffff', bgImage: null, bgFit: 'cover',
  elements: [
    text('event', '{{event}}', 4, 3.5, 72, 5, 9, { weight: 600 }),
    { id: 'rule', type: 'rect', x: 4, y: 9, w: 72, h: 0.8, color: '#000000' },
    text('name', '{{name}}', 4, 11.5, 72, 18, 34, { weight: 800 }),
    text('title', '{{title}}', 4, 32, 51, 5.5, 11, { weight: 500 }),
    text('company', '{{company}}', 4, 38, 51, 8, 14, { valign: 'top' }),
    { id: 'qr', type: 'qr', x: 59.5, y: 30, w: 16.5, h: 16.5 },
  ],
};

export const SAMPLE: Attendee = {
  id: 0, token: 'SAMPLESAMPLE2345', name: 'Maria Santos', email: 'maria@example.com',
  company: 'Northwind Studio', title: 'Product Designer', extra: {}, checkedInAt: null, emailedAt: null, emailError: '',
};

export function fields(a: Attendee, eventName: string): Record<string, string> {
  const [first, ...rest] = a.name.split(/\s+/);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(a.extra)) out[k.toLowerCase()] = v;
  return Object.assign(out, {
    name: a.name, 'first name': first, 'last name': rest.join(' '),
    company: a.company, title: a.title, email: a.email, event: eventName,
  });
}
export const BUILT_IN = ['name', 'first name', 'last name', 'company', 'title', 'email', 'event'];

export const fill = (t: string, data: Record<string, string>) =>
  t.replace(/\{\{\s*(.*?)\s*\}\}/g, (_, k: string) => data[k.toLowerCase()] ?? '');

export const PT = 25.4 / 72; // one point in mm
export const LINE = 1.12;
let ctx: CanvasRenderingContext2D | null = null;

/** Wraps text and shrinks it until it fits its box. Sizes in mm. */
export function layout(el: TextEl, content: string) {
  ctx ??= document.createElement('canvas').getContext('2d')!;
  ctx.font = `${el.weight} 100px ${FONTS[el.font] ?? FONTS.Archivo}`;
  const cache = new Map<string, number>();
  const width = (s: string) => {
    let w = cache.get(s);
    if (w === undefined) cache.set(s, (w = ctx!.measureText(s).width / 100));
    return w;
  };
  const wrap = (size: number) => {
    const max = (el.w / size) * 0.99;
    const lines: string[] = [];
    let widest = 0;
    for (const para of content.split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (line && width(next) > max) { lines.push(line); line = word; } else line = next;
        widest = Math.max(widest, width(line));
      }
      lines.push(line);
    }
    return { lines, ok: widest <= max && lines.length * LINE * size <= el.h + 0.01 };
  };
  let size = el.size * PT;
  let result = wrap(size);
  while (el.fit && !result.ok && size > 1.2) { size *= 0.97; result = wrap(size); }
  return { size, lines: result.lines };
}

const u = (mm: number) => `calc(var(--mm) * ${mm})`;
const V = { top: 'flex-start', middle: 'center', bottom: 'flex-end' };

function Element({ el, data, token }: { el: El; data: Record<string, string>; token: string }) {
  const box: CSSProperties = { position: 'absolute', left: u(el.x), top: u(el.y), width: u(el.w), height: u(el.h) };
  if (el.type === 'rect') {
    // An SVG fill prints even when the browser is set to skip background colours.
    return <svg style={box} preserveAspectRatio="none" viewBox="0 0 1 1"><rect width="1" height="1" fill={el.color} /></svg>;
  }
  if (el.type === 'image') return <img src={el.src} alt="" style={{ ...box, objectFit: 'contain' }} />;
  if (el.type === 'qr') {
    const { size, d } = qrPath(token);
    return (
      <svg style={box} viewBox={`-2 -2 ${size + 4} ${size + 4}`} shapeRendering="crispEdges">
        <rect x="-2" y="-2" width={size + 4} height={size + 4} fill="#fff" /><path d={d} fill="#000" />
      </svg>
    );
  }
  let content = fill(el.text, data);
  if (el.upper) content = content.toUpperCase();
  if (!content.trim()) return null;
  const { size, lines } = layout(el, content);
  return (
    <div style={{ ...box, display: 'flex', flexDirection: 'column', justifyContent: V[el.valign], color: el.color }}>
      <div style={{ fontFamily: FONTS[el.font] ?? FONTS.Archivo, fontWeight: el.weight, fontSize: u(size), lineHeight: LINE, textAlign: el.align, whiteSpace: 'pre' }}>
        {lines.map((l, i) => <div key={i}>{l || ' '}</div>)}
      </div>
    </div>
  );
}

/** The one renderer behind the designer, the preview and the printout. `mm` is the CSS length of a millimetre. */
export const LabelView = memo(function LabelView({ label, attendee, eventName, mm }: { label: Label; attendee: Attendee; eventName: string; mm: string }) {
  const data = useMemo(() => fields(attendee, eventName), [attendee, eventName]);
  return (
    <div className="label" style={{ '--mm': mm, width: u(label.width), height: u(label.height) } as CSSProperties}>
      <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}><rect width="100%" height="100%" fill={label.bg} /></svg>
      {label.bgImage && <img src={label.bgImage} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: label.bgFit }} />}
      {label.elements.map((el) => <Element key={el.id} el={el} data={data} token={attendee.token} />)}
    </div>
  );
});
