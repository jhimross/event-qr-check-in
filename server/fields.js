const BUILT_IN = [['name', 'Name'], ['email', 'Email'], ['company', 'Company'], ['title', 'Job title']];
const RESERVED = ['name', 'first name', 'last name', 'email', 'company', 'title', 'event'];
const text = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

const blank = (key, label, builtIn) => ({ key, label, builtIn, type: 'text', options: [], required: key === 'name', show: true, list: builtIn });

/** Which details are kept about each attendee. Custom ones live in the attendee's `extra`, under their name. */
export function createFields({ db, getKv, setKv }) {
  const read = () => {
    const saved = getKv('fields', []);
    return [...saved, ...BUILT_IN.filter(([k]) => !saved.some((f) => f.key === k)).map(([k, l]) => blank(k, l, true))];
  };

  /** Matches names whatever their capitals, and adds fields that are new, such as from an import. */
  const adopt = (extra) => {
    const fields = read();
    const out = {};
    let added = false;
    for (const [k, v] of Object.entries(extra)) {
      let f = fields.find((x) => !x.builtIn && same(x.key, k));
      if (!f) { f = blank(k, k, false); fields.push(f); added = true; }
      out[f.key] = v;
    }
    if (added) setKv('fields', fields);
    return out;
  };

  const save = (input, removed) => {
    const current = read();
    const next = [];
    const renames = new Map();
    for (const raw of Array.isArray(input) ? input.slice(0, 100) : []) {
      const old = current.find((f) => f.key === raw?.key);
      const label = text(raw?.label, 80);
      if (!label) throw new Error('Every field needs a name.');
      if (/[{}]/.test(label)) throw new Error('Field names cannot contain { or }.');
      const options = [...new Set((Array.isArray(raw.options) ? raw.options : []).map((o) => text(o, 200)).filter(Boolean))].slice(0, 200);
      const builtIn = !!old?.builtIn;
      const type = raw.type === 'select' && old?.key !== 'name' && old?.key !== 'email' ? 'select' : 'text';
      if (type === 'select' && !options.length) throw new Error(`Add at least one choice for “${label}”.`);
      if (!builtIn && RESERVED.some((r) => same(r, label))) throw new Error(`“${label}” is already used by the app. Choose another name.`);
      const key = builtIn ? old.key : label;
      if (old && !builtIn && old.key !== key) renames.set(old.key, key);
      const isName = key === 'name' && builtIn;
      next.push({ key, label, builtIn, type, options: type === 'select' ? options : [], show: isName || !!raw.show, required: isName || (!!raw.show && !!raw.required), list: isName || !!raw.list });
    }
    const gone = new Set((Array.isArray(removed) ? removed : []).filter((k) => current.some((f) => f.key === k && !f.builtIn)));
    // Fields that appeared while this was being edited, say from an import elsewhere, are kept.
    const known = new Set((input ?? []).map((f) => f?.key));
    for (const f of current) if (!known.has(f.key) && !gone.has(f.key)) next.push(f);
    for (const [i, f] of next.entries()) {
      if (next.some((o, j) => j < i && same(o.label, f.label))) throw new Error(`Two fields are called “${f.label}”. Give each its own name.`);
    }

    db.exec('BEGIN');
    try {
      if (renames.size || gone.size) {
        const put = db.prepare('UPDATE attendees SET extra = ? WHERE id = ?');
        for (const r of db.prepare('SELECT id, extra FROM attendees').all()) {
          const extra = Object.fromEntries(Object.entries(JSON.parse(r.extra)).filter(([k]) => !gone.has(k)).map(([k, v]) => [renames.get(k) ?? k, v]));
          const json = JSON.stringify(extra);
          if (json !== r.extra) put.run(json, r.id);
        }
      }
      if (renames.size) {
        const lower = new Map([...renames].map(([a, b]) => [a.toLowerCase(), b]));
        const swap = (s) => String(s ?? '').replace(/\{\{\s*(.*?)\s*\}\}/g, (all, k) => (lower.has(k.toLowerCase()) ? `{{${lower.get(k.toLowerCase())}}}` : all));
        const label = getKv('label', null);
        if (label) {
          setKv('label', { ...label, elements: label.elements.map((e) => (e.type === 'text' ? { ...e, text: swap(e.text) } : e)) });
          setKv('labelRev', getKv('labelRev', 0) + 1);
        }
        const mail = getKv('mail', null);
        if (mail) setKv('mail', { subject: swap(mail.subject), body: swap(mail.body) });
      }
      setKv('fields', next);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return next;
  };
  return { read, adopt, save };
}
