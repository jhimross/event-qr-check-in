import { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize, Minimize } from 'lucide-react';
import QrScanner from 'qr-scanner';
import { api, ApiError, message, type Attendee } from './api';
import { AttendeeForm } from './AttendeeForm';
import { matches, time } from './Attendees';
import { LabelView } from './label';
import { useStore, type PrintMode } from './store';
import { useWakeLock } from './ui';

type Result = { status: 'ok' | 'already'; attendee: Attendee } | { status: 'error'; text: string };

let audio: AudioContext | null = null;
function beep(good: boolean) {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = good ? 880 : 220;
    g.gain.value = 0.15;
    o.connect(g).connect(audio.destination);
    o.start(); o.stop(audio.currentTime + (good ? 0.12 : 0.4));
  } catch { /* sound is optional */ }
}

export function CheckIn({ full, onFull }: { full: boolean; onFull: () => void }) {
  const { attendees, settings, label, put, print, notify, printMode, setPrintMode, printer } = useStore();
  const [result, setResult] = useState<Result | null>(null);
  const auto = printMode !== 'off';
  useWakeLock(printMode === 'station');
  const [q, setQ] = useState('');
  const [walkIn, setWalkIn] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const band = useRef<HTMLDivElement>(null);
  useEffect(() => { if (result) band.current?.scrollIntoView({ block: 'nearest' }); }, [result]);

  const checkIn = useCallback(async (who: { token: string } | { id: number }) => {
    try {
      const r = await api<{ status: 'ok' | 'already'; attendee: Attendee }>('POST', '/checkin', who);
      put(r.attendee); setResult(r); beep(r.status === 'ok');
      // Someone already checked in gets a warning, not a second label.
      if (r.status === 'ok' && auto) print([r.attendee]);
    } catch (e) {
      beep(false);
      setResult({ status: 'error', text: e instanceof ApiError ? e.message : message(e) });
    }
  }, [auto, print, put]);

  const undo = async (a: Attendee) => {
    try {
      put(await api<Attendee>('POST', `/attendees/${a.id}/undo`));
      setResult((r) => (r && r.status !== 'error' && r.attendee.id === a.id ? null : r));
      notify(`Check-in undone for ${a.name}.`);
    } catch (e) { notify(message(e), true); }
  };

  const found = q.trim() ? attendees.filter((a) => matches(a, q.trim())).slice(0, 8) : [];
  const recent = attendees.filter((a) => a.checkedInAt).sort((a, b) => b.checkedInAt!.localeCompare(a.checkedInAt!)).slice(0, 6);

  return (
    <main className="page checkin">
      <div className="head"><h1>{full ? settings.eventName : 'Check-in'}</h1><div className="bar">
        {full && <span className="dim"><b>{attendees.filter((a) => a.checkedInAt).length}</b> of {attendees.length} checked in</span>}
        <button onClick={onFull}>{full ? <Minimize size={16} /> : <Maximize size={16} />}{full ? 'Exit full screen' : 'Full screen'}</button>
      </div></div>
      <section>
        <Camera onCode={(token) => checkIn({ token })} />
        <form className="stack" onSubmit={(e) => {
          e.preventDefault();
          const v = q.trim();
          if (!v) return;
          // Handheld scanners type the code and press Enter.
          if (attendees.some((a) => a.token === v.toUpperCase()) || /^[A-Z2-9]{16}$/i.test(v)) { checkIn({ token: v }); setQ(''); }
          else if (found.length === 1) { checkIn({ id: found[0].id }); setQ(''); }
        }}>
          <label>Handheld scanner or name search
            <input ref={field} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Scan here, or type a name" autoComplete="off" autoFocus />
          </label>
        </form>
        {q.trim() && <ul className="people">{found.map((a) => (
          <li key={a.id}><span><b>{a.name}</b> <span className="dim">{a.company}</span></span>
            <button onClick={() => { checkIn({ id: a.id }); setQ(''); field.current?.focus(); }}>{a.checkedInAt ? 'Show' : 'Check in'}</button></li>
        ))}{!found.length && <li className="dim">Nobody matches. You can add them as a walk-in.</li>}</ul>}
        <div className="bar">
          <label className="print-mode">Labels from this device
            <select value={printMode} onChange={(e) => setPrintMode(e.target.value as PrintMode)}>
              {printer && <option value="direct">Print on {printer.label}</option>}
              <option value="here">Print here, with the print dialog</option>
              <option value="station">Print here, and for all devices (print station)</option>
              <option value="send">Send to the print station</option>
              <option value="off">Don’t print at check-in</option>
            </select>
          </label>
          <span className="grow" /><button onClick={() => setWalkIn(true)}>Add walk-in</button>
        </div>
        {(printMode === 'send' || printMode === 'station') && <StationStatus mode={printMode} />}
      </section>

      <section aria-live="assertive">
        {!result && <div className="result idle"><h2>Ready to scan</h2><p>Hold an attendee’s QR code up to the camera.</p></div>}
        {result?.status === 'error' && <div ref={band} className="result error-band"><h2>Not checked in</h2><p>{result.text}</p></div>}
        {result && result.status !== 'error' && (
          <div ref={band} className={`result ${result.status}`}>
            <h2>{result.status === 'ok' ? 'Checked in' : 'Already checked in'}</h2>
            <p>{result.attendee.name}{result.status === 'already' && `, ${time(result.attendee.checkedInAt!)}`}</p>
            <div className="badge"><LabelView label={label} attendee={result.attendee} eventName={settings.eventName} mm={`min(${340 / label.width}px, ${300 / label.height}px)`} /></div>
            <div className="bar">
              <button onClick={() => print([result.attendee])}>{result.status === 'ok' && !auto ? 'Print label' : 'Print again'}</button>
              <button onClick={() => undo(result.attendee)}>Undo check-in</button>
            </div>
          </div>
        )}
        {recent.length > 0 && <><h3>Latest arrivals</h3><ul className="people">{recent.map((a) => (
          <li key={a.id}><span><b>{a.name}</b> <span className="dim">{a.company}</span></span><span className="dim">{time(a.checkedInAt!)} <button className="quiet" aria-label={`Undo check-in for ${a.name}`} onClick={() => undo(a)}>Undo</button></span></li>
        ))}</ul></>}
      </section>
      {walkIn && <AttendeeForm title="Add walk-in" action="Add and check in" onClose={() => setWalkIn(false)} onSaved={(a) => { setWalkIn(false); checkIn({ id: a.id }); }} />}
    </main>
  );
}

function StationStatus({ mode }: { mode: 'send' | 'station' }) {
  const { notify } = useStore();
  const [s, setS] = useState<{ online: boolean; waiting: number } | null>(null);
  useEffect(() => {
    const check = () => api<{ online: boolean; waiting: number }>('GET', '/print').then(setS, () => setS(null));
    check();
    const t = setInterval(check, 3000);
    return () => clearInterval(t);
  }, []);
  if (mode === 'station') return <p className="hint">This device prints labels for every device set to “Send to the print station”. Keep this page open and in front.</p>;
  if (!s) return null;
  return (
    <div className="bar">
      <p className={s.online ? 'hint' : 'error'}>{s.online ? 'Print station is on.' : 'No print station is on. Choose “print station” on the computer with the label printer.'}{s.waiting > 0 && ` Labels waiting: ${s.waiting}.`}</p>
      {!s.online && s.waiting > 0 && <button className="quiet" onClick={() => api<typeof s>('POST', '/print/clear', {}).then(setS, (e) => notify(message(e), true))}>Clear waiting labels</button>}
    </div>
  );
}

function Camera({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const handler = useRef(onCode);
  handler.current = onCode;
  const [on, setOn] = useState(false);
  useWakeLock(on);
  const [error, setError] = useState('');
  const [cameras, setCameras] = useState<QrScanner.Camera[]>([]);
  const [camera, setCamera] = useState(localStorage.getItem('camera') ?? 'environment');

  useEffect(() => {
    if (!on) return;
    let live = true;
    let last = { code: '', seen: 0 };
    const scanner = new QrScanner(video.current!, ({ data }) => {
      // The camera reads the same code many times a second. Count it again only
      // after it has been out of view for a moment.
      const now = Date.now();
      const repeat = data === last.code && now - last.seen < 2500;
      last = { code: data, seen: now };
      if (!repeat && data) handler.current(data);
    }, { preferredCamera: camera, highlightScanRegion: true, returnDetailedScanResult: true, maxScansPerSecond: 10 });
    scanner.start().then(
      () => QrScanner.listCameras().then((c) => { if (live) setCameras(c); }),
      () => {
        if (!live) return;
        setError(window.isSecureContext
          ? 'The camera could not start. Allow camera access for this page in your browser, and close other apps using it.'
          : 'Browsers only allow the camera on https:// or localhost. Open the app through a secure address.');
        setOn(false);
      });
    return () => { live = false; scanner.destroy(); };
  }, [on, camera]);

  return (
    <div className="camera">
      {on ? <video ref={video} muted playsInline /> : (
        <div className="camera-off">
          {error && <p role="alert">{error}</p>}
          <button className="primary" onClick={() => { setError(''); setOn(true); }}>Start camera</button>
        </div>
      )}
      {on && <div className="camera-bar">
        {cameras.length > 1 && <select aria-label="Camera" value={camera} onChange={(e) => { setCamera(e.target.value); localStorage.setItem('camera', e.target.value); }}>
          {!cameras.some((c) => c.id === camera) && <option value={camera}>Default camera</option>}
          {cameras.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>}
        <button onClick={() => setOn(false)}>Stop camera</button>
      </div>}
    </div>
  );
}
