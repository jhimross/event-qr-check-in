import { useState } from 'react';
import { api, message, valueOf, type Attendee, type Field } from './api';
import { useStore } from './store';
import { Modal } from './ui';

export function AttendeeForm({ attendee, title, action, onClose, onSaved }: {
  attendee?: Attendee; title: string; action: string; onClose: () => void; onSaved: (a: Attendee) => void;
}) {
  const { settings, put } = useStore();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = settings.fields.filter((f) => f.show);
  return (
    <Modal title={title} onClose={onClose}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        // Hidden fields keep whatever they hold.
        const get = (field: Field) => (field.show ? String(f.get(`f-${field.key}`) ?? '') : valueOf(attendee, field));
        const built = Object.fromEntries(settings.fields.filter((x) => x.builtIn).map((x) => [x.key, get(x)]));
        const extra = { ...attendee?.extra };
        for (const x of shown) if (!x.builtIn && (get(x) || x.key in extra)) extra[x.key] = get(x);
        setBusy(true);
        try {
          const a = await api<Attendee>(attendee ? 'PUT' : 'POST', attendee ? `/attendees/${attendee.id}` : '/attendees',
            { ...built, extra });
          put(a); onSaved(a);
        } catch (err) { setError(message(err)); setBusy(false); }
      }}>
        {shown.map((f) => {
          const value = valueOf(attendee, f);
          const common = { name: `f-${f.key}`, defaultValue: value, required: f.required };
          return <label key={f.key}><span>{f.label}{!f.required && <span className="optional"> (optional)</span>}</span>
            {f.type === 'select'
              ? <select {...common}><option value="">Choose…</option>{[...new Set([...f.options, value])].filter(Boolean).map((o) => <option key={o}>{o}</option>)}</select>
              : <input {...common} type={f.key === 'email' && f.builtIn ? 'email' : 'text'} autoFocus={f.key === 'name' && f.builtIn} autoComplete="off" />}</label>;
        })}
        {error && <p className="error" role="alert">{error}</p>}
        <footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{action}</button></footer>
      </form>
    </Modal>
  );
}
