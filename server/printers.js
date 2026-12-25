import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const MM = 25.4 / 72;
const round = (n) => Math.round(n * 10) / 10;

/** Runs a system print command. Never goes through a shell. */
function run(cmd, args, input) {
  return new Promise((ok, fail) => {
    const p = execFile(cmd, args, { env: { ...process.env, LC_ALL: 'C' }, timeout: 20_000 }, (err, out, stderr) =>
      err ? fail(new Error(stderr.trim() || err.message)) : ok(out));
    p.stdin.on('error', () => {}); // lp can exit before reading everything; its own error is reported above
    p.stdin.end(input);
  });
}

export function parsePpd(text) {
  const papers = [...text.matchAll(/^\*PaperDimension ([^/:\r\n]+?)(?:\/([^:\r\n]*))?:\s*"\s*([\d.]+)\s+([\d.]+)\s*"/gm)].map((m) => ({
    id: m[1].trim(),
    // PPD labels write special characters as hex, like <2E> for a full stop.
    label: (m[2] || m[1]).replace(/<([0-9A-Fa-f]{2})>/g, (_, h) => String.fromCharCode(parseInt(h, 16))).trim(),
    w: round(m[3] * MM), h: round(m[4] * MM),
  })).filter((p) => p.w > 0 && p.h > 0);
  return {
    papers,
    custom: /^\*CustomPageSize\s+True/m.test(text),
    dpi: Number(text.match(/^\*DefaultResolution:\s*(\d+)/m)?.[1]) || 300,
  };
}

export function parsePrinters(text) {
  return text.split(/^(?=printer )/m).flatMap((block) => {
    const name = block.match(/^printer (\S+)/)?.[1];
    if (!name) return [];
    return [{
      name,
      label: block.match(/^\s*Description:\s*(.+)$/m)?.[1].trim() || name,
      status: /^printer \S+ disabled/.test(block) ? 'paused' : /^\s*Alerts:.*offline/m.test(block) ? 'offline' : 'ready',
    }];
  });
}

/** The printers installed on the computer running this server (macOS and Linux). */
export const systemPrinters = {
  async list() {
    let text;
    try { text = await run('lpstat', ['-l', '-p']); } catch { return []; }
    const systemDefault = await run('lpstat', ['-d']).then((s) => s.match(/destination:\s*(\S+)/)?.[1], () => undefined);
    return Promise.all(parsePrinters(text).map(async (p) => {
      const ppd = await readFile(`/etc/cups/ppd/${p.name}.ppd`, 'latin1').then(parsePpd, () => ({ papers: [], custom: true, dpi: 300 }));
      return { ...p, ...ppd, isDefault: p.name === systemDefault };
    }));
  },
  async print({ name, media, title, pdf }) {
    await run('lp', ['-d', name, '-t', title, '-o', `media=${media.replace(/[\\"' ]/g, '\\$&')}`], pdf);
  },
};
