import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, ApiError, message, type Attendee, type MailJob, type PrinterConfig, type Settings } from './api';
import { printDirect } from './direct';
import { BUILT_IN, DEFAULT_LABEL, LabelView, type Label } from './label';

/** Where this device's labels come out. A station also prints for every other device. */
export type PrintMode = 'direct' | 'here' | 'station' | 'send' | 'off';
type Job = { key: number; list: Attendee[]; label: Label; eventName: string };
let jobKey = 0;
const savedMode = (printer: PrinterConfig | null): PrintMode => {
  const m = localStorage.getItem('printMode');
  if (m === 'direct' ? printer : m === 'here' || m === 'station' || m === 'send' || m === 'off') return m as PrintMode;
  if (printer) return 'direct';
  return matchMedia('(pointer: coarse)').matches ? 'send' : 'here';
};

type Store = {
  printMode: PrintMode; setPrintMode: (m: PrintMode) => void;
  attendees: Attendee[]; settings: Settings; label: Label;
  setSettings: (s: Settings) => void;
  setLabel: (l: Label) => void;
  mailJob: MailJob | null;
  /** Tells the sync whether this device has design edits the server lacks. */
  labelSync: { current: { rev: number; dirty: boolean } };
  refresh: () => Promise<void>;
  put: (a: Attendee) => void;
  printer: PrinterConfig | null; setPrinter: (p: PrinterConfig | null) => void;
  /** Pass a design to print it as it is on screen, before it has been saved. */
  print: (list: Attendee[], design?: Label) => void;
  notify: (text: string, bad?: boolean) => void;
  /** What can go in {{ }} on labels and in emails. */
  placeholders: { key: string; label: string }[];
};
const Ctx = createContext<Store>(null!);
export const useStore = () => useContext(Ctx);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [attendees, setAttendees] = useState<Attendee[]>([]);
  const [settings, setSettingsState] = useState<Settings | null>(null);
  const [mailJob, setMailJob] = useState<MailJob | null>(null);
  const [offline, setOffline] = useState(false);
  const labelSync = useRef({ rev: 0, dirty: false });
  const [label, setLabel] = useState<Label>(DEFAULT_LABEL);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  // Labels print one job after another, so a quick second scan never replaces the first.
  const [jobs, setJobs] = useState<Job[]>([]);
  const [printer, setPrinterState] = useState<PrinterConfig | null>(null);
  const [chosenMode, setMode] = useState<PrintMode | null>(null);
  const printMode = chosenMode ?? savedMode(printer);
  const direct = useRef<Promise<unknown>>(Promise.resolve());
  const changes = useRef(0);

  const setSettings = useCallback((s: Settings) => { changes.current++; setSettingsState(s); }, []);
  const setPrinter = useCallback((p: PrinterConfig | null) => { changes.current++; setPrinterState(p); }, []);

  const refresh = useCallback(async () => {
    // Drop a poll that started before a local change, or it would undo it on screen.
    const at = changes.current;
    let s;
    try {
      s = await api<{ attendees: Attendee[]; settings: Settings; printer: PrinterConfig | null; labelRev: number; mailJob: MailJob }>('GET', '/sync');
      setOffline(false);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500) setOffline(true);
      throw e;
    }
    if (at === changes.current) {
      const keep = <T,>(next: T) => (old: T) => (JSON.stringify(old) === JSON.stringify(next) ? old : next);
      setAttendees(keep(s.attendees));
      setSettingsState(keep<Settings | null>(s.settings));
      setPrinterState(keep(s.printer));
    }
    setMailJob((old) => (JSON.stringify(old) === JSON.stringify(s.mailJob) ? old : s.mailJob));
    // Pick up a design edited on another device, unless this one is mid-edit.
    const sync = labelSync.current;
    if (s.labelRev > sync.rev && !sync.dirty) {
      const d = await api<{ label: Label | null; labelRev: number }>('GET', '/design');
      if (d.label && !sync.dirty && d.labelRev > sync.rev) { sync.rev = d.labelRev; setLabel(d.label); }
    }
  }, []);
  const put = useCallback((a: Attendee) => {
    changes.current++;
    setAttendees((old) => (old.some((x) => x.id === a.id) ? old.map((x) => (x.id === a.id ? a : x)) : [...old, a])
      .sort((x, y) => x.name.localeCompare(y.name)));
  }, []);
  const notify = useCallback((text: string, bad?: boolean) => setToast({ text, bad }), []);
  const setPrintMode = useCallback((m: PrintMode) => { localStorage.setItem('printMode', m); setMode(m); }, []);
  const addJob = useCallback((list: Attendee[], l: Label, eventName: string) => {
    if (list.length) setJobs((old) => [...old, { key: ++jobKey, list, label: l, eventName }]);
  }, []);
  // Follow a mailing more closely than the usual 5 seconds.
  useEffect(() => {
    if (!mailJob?.running) return;
    const t = setInterval(() => refresh().catch(() => {}), 1000);
    return () => clearInterval(t);
  }, [mailJob?.running, refresh]);

  const print = (list: Attendee[], design?: Label) => {
    if (!list.length) return;
    if (printMode === 'direct') {
      // One batch at a time, so labels come out in the order people arrived.
      direct.current = direct.current.then(async () => {
        try {
          const now = await api<{ label: Label | null; eventName: string; printer: PrinterConfig | null }>('GET', '/design');
          if (!now.printer) throw new Error('The default printer was removed. Choose one on the Printer page.');
          const status = await printDirect(list, design ?? now.label ?? DEFAULT_LABEL, now.eventName, now.printer);
          if (status === 'ready') notify(`Sent to ${now.printer.label}.`);
          else notify(`${now.printer.label} is ${status}. The label will print when it is back.`, true);
        } catch (e) { notify(`The label was not printed. ${message(e)}`, true); }
      });
      return;
    }
    if (printMode !== 'send' || list.some((a) => !a.id)) return addJob(list, label, settings!.eventName);
    api<{ online: boolean }>('POST', '/print', { ids: list.map((a) => a.id) }).then(
      (r) => (r.online ? notify('Sent to the print station.') : notify('No print station is on. The label will wait until one is.', true)),
      (e) => notify(`The label was not sent. ${message(e)}`, true));
  };

  const printing = jobs.length > 0;
  const loaded = !!settings;
  useEffect(() => {
    if (printMode !== 'station' || printing || !loaded) return;
    let live = true, failed = false;
    let t: ReturnType<typeof setTimeout>;
    const take = async () => {
      try {
        const r = await api<{ attendees: Attendee[]; label: Label | null; eventName: string }>('POST', '/print/take', {});
        failed = false;
        // Print even if this effect just ended: the server has already handed these over.
        addJob(r.attendees, r.label ?? DEFAULT_LABEL, r.eventName);
      } catch (e) {
        if (!failed) notify(`Print station: ${message(e)}`, true);
        failed = true;
      }
      if (live) t = setTimeout(take, 1000);
    };
    take();
    return () => { live = false; clearTimeout(t); };
  }, [printMode, printing, loaded, addJob, notify]);

  useEffect(() => {
    api<{ attendees: Attendee[]; settings: Settings; label: Label | null; labelRev: number; printer: PrinterConfig | null }>('GET', '/state')
      .then((s) => { setAttendees(s.attendees); if (s.label) setLabel(s.label); labelSync.current.rev = s.labelRev; setPrinter(s.printer ?? null); setSettings(s.settings); })
      .catch((e) => setError(message(e)));
    const t = setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.bad ? 8000 : 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const placeholders = useMemo(() => {
    const all = settings?.fields ?? [];
    const named = (key: string) => ({ key, label: all.find((f) => f.builtIn && f.key === key)?.label ?? key[0].toUpperCase() + key.slice(1) });
    return [...BUILT_IN.map(named), ...all.filter((f) => !f.builtIn).map((f) => ({ key: f.key, label: f.label }))];
  }, [settings?.fields]);

  if (error) return <main className="center"><h1>Could not open the event</h1><p>{error}</p><button className="primary" onClick={() => location.reload()}>Try again</button></main>;
  if (!settings) return null;
  return (
    <Ctx.Provider value={{ mailJob, labelSync, printer, setPrinter, printMode, setPrintMode, attendees, settings, label, setSettings, setLabel, refresh, put, print, notify, placeholders }}>
      {offline && <div className="offline" role="alert">Connection lost. Check-ins will not work until this device reaches the check-in server again. Retrying…</div>}
      {children}
      <div className="toast-area" role="status">{toast && <div className={toast.bad ? 'toast bad' : 'toast'}>{toast.text}</div>}</div>
      {jobs[0] && <PrintJob key={jobs[0].key} job={jobs[0]} done={() => setJobs((old) => old.slice(1))} />}
    </Ctx.Provider>
  );
}

function PrintJob({ job: { list, label, eventName }, done }: { job: Job; done: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const doneRef = useRef(done);
  doneRef.current = done;
  useEffect(() => {
    let live = true;
    let fallback: ReturnType<typeof setTimeout>;
    const finish = () => doneRef.current();
    window.addEventListener('afterprint', finish);
    Promise.all([...ref.current!.querySelectorAll('img')].map((i) => i.decode().catch(() => {}))).then(() => { 
      if (!live) return;
      // In case a browser never reports that printing ended, don't hold up the queue forever.
      fallback = setTimeout(finish, 60_000);
      window.print();
    });
    return () => { live = false; clearTimeout(fallback); window.removeEventListener('afterprint', finish); };
  }, []);
  return createPortal(
    <div className="print-root" ref={ref}>
      <style>{`@page { size: ${label.width}mm ${label.height}mm; margin: 0; }`}</style>
      {list.map((a, i) => <div className="print-page" key={i}><LabelView label={label} attendee={a} eventName={eventName} mm="1mm" /></div>)}
    </div>,
    document.body,
  );
}
