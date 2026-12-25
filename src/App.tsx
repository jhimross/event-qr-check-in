import { useEffect, useState } from 'react';
import { Mail, PanelLeftClose, PanelLeftOpen, Printer, ScanLine, Settings as Gear, Tag, Users } from 'lucide-react';
import { api, message, type Settings } from './api';
import { Attendees } from './Attendees';
import { CheckIn } from './CheckIn';
import { Designer } from './Designer';
import { Emails } from './Emails';
import { PrinterPage } from './Printer';
import { SettingsPage } from './Settings';
import { StoreProvider, useStore } from './store';

const TABS = {
  attendees: ['Attendees', Users], checkin: ['Check-in', ScanLine], emails: ['Emails', Mail], label: ['Label design', Tag], printer: ['Printer', Printer], settings: ['Settings', Gear],
} as const;
type Tab = keyof typeof TABS;
const current = (): Tab => { const h = location.hash.slice(1); return h in TABS ? (h as Tab) : 'attendees'; };

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ authed: boolean }>('GET', '/session').then((s) => setAuthed(s.authed), (e) => { setError(message(e)); setAuthed(false); });
    const out = () => setAuthed(false);
    window.addEventListener('signed-out', out);
    return () => window.removeEventListener('signed-out', out);
  }, []);
  if (authed === null) return null;
  if (authed) return <StoreProvider><Shell /></StoreProvider>;
  return (
    <main className="center">
      <h1>Event check-in</h1>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api('POST', '/login', { passcode: new FormData(e.currentTarget).get('passcode') });
          setError(''); setAuthed(true);
        } catch (err) { setError(message(err)); }
      }}>
        <label>Organizer passcode<input name="passcode" type="password" autoComplete="current-password" autoFocus required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary">Continue</button>
      </form>
    </main>
  );
}

function Shell() {
  const { attendees, settings, setSettings, notify } = useStore();
  const [tab, setTab] = useState(current);
  const [name, setName] = useState(settings.eventName);
  // Until someone chooses, the menu folds only in the designer, which needs the width.
  const [menu, setMenu] = useState(localStorage.getItem('menu'));
  const [full, setFull] = useState(false);
  const icons = menu ? menu === 'icons' : tab === 'label';
  const toggleMenu = () => { const next = icons ? 'open' : 'icons'; localStorage.setItem('menu', next); setMenu(next); };
  const toggleFull = () => {
    // Where the browser has no full screen (iPhone), hiding the menu still helps.
    if (full) { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }
    else document.documentElement.requestFullscreen?.().catch(() => {});
    setFull(!full);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); toggleMenu(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    const f = () => setTab(current());
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  // Follow a rename made on another device, but not while typing here.
  useEffect(() => {
    if (!document.activeElement?.classList.contains('event-name')) setName(settings.eventName);
  }, [settings.eventName]);
  const saveName = async () => {
    if (name.trim() === settings.eventName) return;
    try { const s = await api<Settings>('PUT', '/settings', { eventName: name }); setSettings(s); setName(s.eventName); }
    catch (e) { notify(message(e), true); }
  };
  const here = attendees.filter((a) => a.checkedInAt).length;
  return (
    <div className={`app${icons ? ' rail' : ''}${full && tab === 'checkin' ? ' full' : ''}`}>
      <header className="side">
        <div className="side-top"><input className="event-name" aria-label="Event name" title="Click to rename the event" value={name} maxLength={200}
          onChange={(e) => setName(e.target.value)} onBlur={saveName} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
          <button className="menu-toggle" aria-expanded={!icons} aria-label={icons ? 'Show menu text' : 'Hide menu text'} title={`${icons ? 'Show' : 'Hide'} menu text (${/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+'}B)`} onClick={toggleMenu}>
            {icons ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}</button></div>
        <nav aria-label="Main">{Object.entries(TABS).map(([k, [v, Icon]]) => <a key={k} href={`#${k}`} data-tip={v} aria-current={tab === k ? 'page' : undefined}><Icon size={20} aria-hidden /><span>{k === 'label' ? <>Label<span className="not-phone"> design</span></> : v}</span></a>)}</nav>
        <div className="arrivals"><div className="count"><b>{here}</b> of {attendees.length}<span> checked in</span></div>
          <progress value={here} max={attendees.length || 1} aria-label="Checked in" /></div>
      </header>
      <div className="content">
        {tab === 'attendees' ? <Attendees /> : tab === 'checkin' ? <CheckIn full={full} onFull={toggleFull} /> : tab === 'emails' ? <Emails /> : tab === 'printer' ? <PrinterPage /> : tab === 'settings' ? <SettingsPage /> : <Designer />}
      </div>
    </div>
  );
}
