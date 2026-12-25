import { useEffect, useRef, useState } from 'react';
import { Send, Square } from 'lucide-react';
import { api, message as errorText, type Attendee } from './api';
import { useStore } from './store';
import { Modal } from './ui';

type Account = { provider: 'gmail' | 'other'; address: string; fromName: string; host: string; port: number; user: string };
type Message = { subject: string; body: string };
type MailState = { account: Account | null; message: Message };

export const hasEmail = (a: Attendee) => /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/.test(a.email);
const people = (n: number) => (n === 1 ? '1 person' : `${n} people`);

export function MailProgress() {
  const { mailJob: j, notify, refresh } = useStore();
  if (!j) return null;
  if (!j.running) return j.error ? <p className="notice bad" role="alert">Sending stopped. {j.error}</p> : null;
  const done = j.sent + j.failed;
  return (
    <div className="notice" role="status">
      <div className="grow stack tight"><span>Sending QR codes: {done} of {j.total}{j.failed > 0 && `, ${j.failed} failed`}</span>
        <progress value={done} max={j.total} aria-label="Emails sent" /></div>
      <button onClick={() => api('POST', '/mail/stop', {}).then(refresh).catch((e) => notify(errorText(e), true))}><Square size={15} />Stop</button>
    </div>
  );
}

/** Asks before sending, because an email cannot be taken back. */
export function SendDialog({ list, onClose }: { list: Attendee[]; onClose: () => void }) {
  const { notify, refresh } = useStore();
  const [account, setAccount] = useState<Account | null | undefined>();
  const reachable = list.filter(hasEmail);
  const fresh = reachable.filter((a) => !a.emailedAt);
  const again = reachable.length - fresh.length;
  const [repeat, setRepeat] = useState(!fresh.length);
  const [busy, setBusy] = useState(false);
  const target = repeat ? reachable : fresh;
  useEffect(() => { api<MailState>('GET', '/mail').then((s) => setAccount(s.account), (e) => { notify(errorText(e), true); onClose(); }); }, []);
  if (account === undefined) return null;
  if (!account) return (
    <Modal title="Connect your email first" onClose={onClose}>
      <p>To send QR codes, connect the email account they should come from.</p>
      <footer><button onClick={onClose}>Cancel</button><a className="button primary" href="#emails" onClick={onClose}>Go to Emails</a></footer>
    </Modal>
  );
  return (
    <Modal title={target.length ? `Email QR codes to ${target.length === 1 ? target[0].name : people(target.length)}?` : 'Nobody to email'} onClose={onClose}>
      <div className="stack">
        {target.length > 0 && <p>Each person gets their own QR code from <b>{account.address}</b>. Emails go out about one per second.</p>}
        {list.length > reachable.length && <p className="hint">Left out because they have no valid email address: {people(list.length - reachable.length)}.</p>}
        {again > 0 && <label className="check"><input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} />Send again to {people(again)} already emailed</label>}
      </div>
      <footer><button onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !target.length} onClick={async () => {
        setBusy(true);
        try { await api('POST', '/mail/send', { ids: target.map((a) => a.id) }); await refresh(); onClose(); }
        catch (e) { notify(errorText(e), true); setBusy(false); }
      }}><Send size={16} />Send {target.length === 1 ? 'email' : `${target.length} emails`}</button></footer>
    </Modal>
  );
}

export function Emails() {
  const { attendees, placeholders, notify, mailJob, settings } = useStore();
  const [state, setState] = useState<MailState | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Message>({ subject: '', body: '' });
  const [preview, setPreview] = useState({ subject: '', html: '' });
  const [sending, setSending] = useState<Attendee[] | null>(null);
  const [busy, setBusy] = useState(false);
  const body = useRef<HTMLTextAreaElement>(null);
  const first = attendees[0]?.id ?? 0;

  useEffect(() => { api<MailState>('GET', '/mail').then((s) => { setState(s); setDraft(s.message); }, (e) => setError(errorText(e))); }, []);
  useEffect(() => {
    if (!state) return;
    let live = true;
    const t = setTimeout(() => api<typeof preview>('POST', '/mail/preview', { ...draft, id: first }).then((p) => { if (live) setPreview(p); }, () => {}), 250);
    return () => { live = false; clearTimeout(t); };
  }, [draft, first, state, settings.eventName]);

  if (error) return <main className="page"><h1>Emails</h1><p className="error" role="alert">{error}</p></main>;
  if (!state) return null;
  const reachable = attendees.filter(hasEmail);
  const left = reachable.filter((a) => !a.emailedAt);
  const failed = attendees.filter((a) => a.emailError);
  const unsaved = draft.subject !== state.message.subject || draft.body !== state.message.body;
  const act = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e) { notify(errorText(e), true); } setBusy(false); };

  return (
    <main className="page">
      <div className="head"><div><h1>Emails</h1><p className="dim">{reachable.length - left.length} of {people(reachable.length)} with an email address have been sent their QR code.</p></div>
        <button className="primary" disabled={!left.length || unsaved || !!mailJob?.running} onClick={() => setSending(left)}><Send size={16} />{left.length ? `Send to ${left.length} not sent yet` : 'Everyone has been sent theirs'}</button>
      </div>
      {unsaved && left.length > 0 && <p className="hint">Save your message before sending.</p>}
      <MailProgress />
      {failed.length > 0 && <details className="card"><summary>{people(failed.length)} could not be emailed</summary>
        <ul className="plain">{failed.map((a) => <li key={a.id}><b>{a.name}</b> {a.email}<div className="dim">{a.emailError}</div></li>)}</ul></details>}
      <div className="split">
        <div className="stack">
          <section className="card stack">
            <h2>Send from</h2>
            {state.account && !editing ? (
              <div className="bar"><div className="grow"><b>{state.account.fromName || state.account.address}</b><div className="dim">{state.account.address}</div></div>
                <button onClick={() => setEditing(true)}>Change</button></div>
            ) : <AccountForm account={state.account} suggestedName={settings.eventName} onCancel={state.account ? () => setEditing(false) : undefined}
              onSaved={(s) => { setState({ ...s, message: state.message }); setEditing(false); notify(s.account ? 'Email account connected.' : 'Email account removed.'); }} />}
          </section>
          <section className="card stack">
            <h2>Message</h2>
            <label>Subject<input value={draft.subject} maxLength={300} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></label>
            <label>Text<textarea ref={body} rows={11} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></label>
            <select aria-label="Insert a placeholder" value="" onChange={(e) => {
              const t = body.current!;
              setDraft({ ...draft, body: draft.body.slice(0, t.selectionStart) + `{{${e.target.value}}}` + draft.body.slice(t.selectionEnd) });
            }}><option value="" disabled>Insert placeholder…</option>{placeholders.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
            <p className="hint">The QR code is added below your text. Mention the date and venue here.</p>
            <div className="bar">
              <button className="primary" disabled={busy || !unsaved} onClick={() => act(async () => { setState(await api<MailState>('PUT', '/mail/message', draft)); notify('Message saved.'); })}>Save message</button>
              <button disabled={busy || unsaved || !state.account} onClick={() => act(async () => { const r = await api<{ to: string }>('POST', '/mail/test', { id: first }); notify(`Test sent to ${r.to}.`); })}>Send a test to myself</button>
            </div>
          </section>
        </div>
        <section className="card preview"><div className="dim">Preview{attendees[0] && ` for ${attendees[0].name}`}</div><h2>{preview.subject}</h2>
          <iframe title="Email preview" sandbox="" srcDoc={preview.html} /></section>
      </div>
      {sending && <SendDialog list={sending} onClose={() => setSending(null)} />}
    </main>
  );
}

function AccountForm({ account, suggestedName, onSaved, onCancel }: { account: Account | null; suggestedName: string; onSaved: (s: MailState) => void; onCancel?: () => void }) {
  const [provider, setProvider] = useState(account?.provider ?? 'gmail');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const gmail = provider === 'gmail';
  const run = async (fn: () => Promise<MailState>) => {
    setBusy(true); setError('');
    try { onSaved(await fn()); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.currentTarget)); run(() => api('PUT', '/mail/account', { ...f, provider })); }}>
      <label>Email service<select value={provider} onChange={(e) => setProvider(e.target.value as 'gmail')}><option value="gmail">Gmail or Google Workspace</option><option value="other">Another mail service (SMTP)</option></select></label>
      <label>Sender name<input name="fromName" defaultValue={account?.fromName ?? suggestedName} /></label>
      <label>Email address<input name="address" type="email" required defaultValue={account?.address} autoComplete="off" /></label>
      {!gmail && <><div className="grid2"><label>Mail server<input name="host" required placeholder="smtp.example.com" defaultValue={account?.provider === 'other' ? account.host : ''} /></label>
        <label>Port<input name="port" inputMode="numeric" defaultValue={account?.provider === 'other' ? account.port : 587} /></label></div>
        <label>Username, if it is not the email address<input name="user" autoComplete="off" defaultValue={account?.provider === 'other' && account.user !== account.address ? account.user : ''} /></label></>}
      <label>{gmail ? 'App password' : 'Password'}<input name="pass" type="password" autoComplete="new-password" placeholder={account ? 'Leave empty to keep the saved one' : ''} /></label>
      {gmail && <p className="hint">Google needs an app password here, not your normal one. Turn on 2-Step Verification, then create one at <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">myaccount.google.com/apppasswords</a>. A Workspace admin may have turned this off.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="bar"><button className="primary" disabled={busy}>{busy ? 'Checking…' : 'Connect'}</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
        {account && <button type="button" className="quiet danger" onClick={() => run(() => api('POST', '/mail/account/remove', {}))}>Remove account</button>}</div>
    </form>
  );
}
