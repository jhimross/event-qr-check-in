import { api, type Attendee, type PrinterConfig } from './api';
import { fields, fill, FONTS, layout, LINE, PT, type Label } from './label';
import { qrPath } from './qr';

/** Where the label sits on the paper: centred, real size, turned only when that makes it fit. */
export function place(label: Label, p: Pick<PrinterConfig, 'paper' | 'w' | 'h' | 'turn'>) {
  const at = (turn: number) => {
    const side = turn % 180 !== 0;
    const w = side ? label.height : label.width, h = side ? label.width : label.height;
    const paper = p.paper === 'label' || !p.w || !p.h ? { w, h } : { w: p.w, h: p.h };
    // Half a millimetre of tolerance: driver sizes are rounded.
    const fit = Math.min((paper.w + 0.5) / w, (paper.h + 0.5) / h);
    return { turn, paper, scale: fit >= 1 ? 1 : Math.min(paper.w / w, paper.h / h) };
  };
  if (p.turn !== 'auto') return at(p.turn);
  const straight = at(0), turned = at(90);
  return turned.scale > straight.scale ? turned : straight;
}

const images = new Map<string, Promise<HTMLImageElement>>();
function loadImage(src: string) {
  let p = images.get(src);
  if (!p) {
    if (images.size > 20) images.clear();
    images.set(src, (p = (async () => { const i = new Image(); i.src = src; await i.decode(); return i; })()));
  }
  return p;
}

/** Draws a label the way LabelView does, as pixels for the printer. */
async function draw(label: Label, attendee: Attendee, eventName: string, dots: number) {
  const c = document.createElement('canvas');
  c.width = Math.round(label.width * dots); c.height = Math.round(label.height * dots);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = label.bg; g.fillRect(0, 0, c.width, c.height);
  const picture = async (src: string, x: number, y: number, w: number, h: number, fit: Label['bgFit']) => {
    const i = await loadImage(src);
    const pick = fit === 'cover' ? Math.max : Math.min;
    const k = pick(w / i.naturalWidth, h / i.naturalHeight);
    const iw = fit === 'fill' ? w : i.naturalWidth * k, ih = fit === 'fill' ? h : i.naturalHeight * k;
    g.drawImage(i, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
  };
  if (label.bgImage) await picture(label.bgImage, 0, 0, c.width, c.height, label.bgFit);
  const data = fields(attendee, eventName);
  for (const el of label.elements) {
    const x = el.x * dots, y = el.y * dots, w = el.w * dots, h = el.h * dots;
    if (el.type === 'rect') { g.fillStyle = el.color; g.fillRect(x, y, w, h); }
    else if (el.type === 'image') await picture(el.src, x, y, w, h, 'contain');
    else if (el.type === 'qr') {
      const { size, d } = qrPath(attendee.token);
      // Whole printer dots per square keep the code sharp on label printers.
      const px = Math.max(1, Math.floor(w / (size + 4)));
      g.fillStyle = '#fff'; g.fillRect(x, y, w, h);
      g.save();
      g.translate(Math.round(x + (w - px * size) / 2), Math.round(y + (h - px * size) / 2));
      g.scale(px, px); g.fillStyle = '#000'; g.fill(new Path2D(d));
      g.restore();
    } else {
      let content = fill(el.text, data);
      if (el.upper) content = content.toUpperCase();
      if (!content.trim()) continue;
      const { size, lines } = layout(el, content);
      const px = size * dots, step = px * LINE;
      g.font = `${el.weight} ${px}px ${FONTS[el.font] ?? FONTS.Archivo}`;
      g.fillStyle = el.color; g.textAlign = el.align; g.textBaseline = 'alphabetic';
      const m = g.measureText('x');
      const up = m.fontBoundingBoxAscent, down = m.fontBoundingBoxDescent;
      const top = y + (h - lines.length * step) * { top: 0, middle: 0.5, bottom: 1 }[el.valign];
      const left = x + w * { left: 0, center: 0.5, right: 1 }[el.align];
      lines.forEach((l, i) => g.fillText(l, left, top + i * step + (step - up - down) / 2 + up));
    }
  }
  return c;
}

type Page = { w: number; h: number; pw: number; ph: number; data: Uint8Array; matrix: number[] };

/** A minimal PDF: one lossless picture per page, at an exact position. */
export function buildPdf(pages: Page[]) {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const put = (v: string | Uint8Array) => { const b = typeof v === 'string' ? enc.encode(v) : v; parts.push(b); length += b.length; };
  const obj = (n: number, head: string, stream?: Uint8Array) => {
    offsets[n] = length;
    put(`${n} 0 obj\n${head}\n`);
    if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
    put('endobj\n');
  };
  put('%PDF-1.4\n%\u00e2\u00e3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`);
  pages.forEach((p, i) => {
    const n = 3 + i * 3;
    const content = enc.encode(`q ${p.matrix.map((v) => v.toFixed(4)).join(' ')} cm /L Do Q`);
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.w.toFixed(3)} ${p.h.toFixed(3)}] /Resources << /XObject << /L ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`);
    obj(n + 1, `<< /Length ${content.length} >>`, content);
    obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${p.pw} /Height ${p.ph} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${p.data.length} >>`, p.data);
  });
  const xref = length, count = 3 + pages.length * 3;
  put(`xref\n0 ${count}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}

/** Prints on the default printer of the computer running the app. Returns the printer's status. */
export async function printDirect(list: Attendee[], label: Label, eventName: string, printer: PrinterConfig) {
  const { zlibSync } = await import('fflate');
  const { turn, paper, scale } = place(label, printer);
  // Draw at the printer's own resolution, or an even fraction of a very fine one.
  const dots = printer.dpi / Math.ceil(printer.dpi / 360) / 25.4;
  const pt = 1 / PT;
  let status = 'ready';
  let pages: Page[] = [], bytes = 0;
  const send = async () => {
    if (!pages.length) return;
    const r = await api<{ status: string }>('POST', `/printer/print?w=${paper.w}&h=${paper.h}`, buildPdf(pages));
    status = r.status; pages = []; bytes = 0;
  };
  for (const a of list) {
    const c = await draw(label, a, eventName, dots);
    const rgba = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    const rgb = new Uint8Array(c.width * c.height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4) { rgb[j++] = rgba[i]; rgb[j++] = rgba[i + 1]; rgb[j++] = rgba[i + 2]; }
    const data = zlibSync(rgb);
    const w = label.width * scale * pt, h = label.height * scale * pt;
    const cx = (paper.w * pt) / 2, cy = (paper.h * pt) / 2;
    // Clockwise turn about the middle of the paper (PDF's y axis points up).
    const [cos, sin] = ({ 0: [1, 0], 90: [0, -1], 180: [-1, 0], 270: [0, 1] } as Record<number, number[]>)[turn];
    pages.push({
      w: paper.w * pt, h: paper.h * pt, pw: c.width, ph: c.height, data,
      matrix: [w * cos, w * sin, -h * sin, h * cos, cx - (w * cos - h * sin) / 2, cy - (w * sin + h * cos) / 2],
    });
    bytes += data.length;
    if (bytes > 15e6 || pages.length >= 25) await send();
  }
  await send();
  return status;
}
