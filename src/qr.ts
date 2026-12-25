import QRCode from 'qrcode';

/** QR as one SVG path (1 unit = 1 module), so it prints sharp at any size. */
export function qrPath(text: string) {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
  let d = '';
  for (let y = 0; y < modules.size; y++)
    for (let x = 0; x < modules.size; x++)
      if (modules.get(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return { size: modules.size, d };
}

/** A picture an attendee can keep on their phone: QR, name and event. */
export async function ticketPng(token: string, name: string, eventName: string): Promise<Blob> {
  const W = 900, H = 1120;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const qr = document.createElement('canvas');
  await QRCode.toCanvas(qr, token, { width: 760, margin: 2, errorCorrectionLevel: 'M' });
  g.drawImage(qr, (W - qr.width) / 2, 60);
  g.fillStyle = '#16181d'; g.textAlign = 'center';
  const line = (text: string, y: number, weight: number, size: number) => {
    do g.font = `${weight} ${size}px "Archivo Variable", sans-serif`;
    while (g.measureText(text).width > W - 100 && --size > 14);
    g.fillText(text, W / 2, y);
  };
  line(name, 925, 700, 64);
  line(eventName, 995, 500, 36);
  line('Show this code at check-in', 1055, 400, 28);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('Could not create the picture.'))), 'image/png'));
}

export function download(blob: Blob, filename: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

export const safeName = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 80) || 'attendee';
