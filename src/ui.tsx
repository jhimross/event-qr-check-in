import { useEffect, useRef, type ReactNode } from 'react';
import { qrPath } from './qr';

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} aria-label={title} onCancel={(e) => { if (e.target === ref.current) { e.preventDefault(); onClose(); } }}>
      <header><h2>{title}</h2><button className="quiet" onClick={onClose} aria-label="Close">✕</button></header>
      {children}
    </dialog>
  );
}

export function Qr({ token, label }: { token: string; label: string }) {
  const { size, d } = qrPath(token);
  return (
    <svg className="qr" role="img" aria-label={label} viewBox={`-3 -3 ${size + 6} ${size + 6}`} shapeRendering="crispEdges">
      <rect x="-3" y="-3" width={size + 6} height={size + 6} fill="#fff" /><path d={d} />
    </svg>
  );
}

/** Keeps the screen on while `active`, so a scanning phone or print station does not fall asleep. */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null, live = true;
    // Browsers drop the lock whenever the page is hidden, so ask again on return.
    const ask = () => {
      if (document.visibilityState === 'visible')
        navigator.wakeLock.request('screen').then((l) => { if (live) lock = l; else l.release(); }, () => {});
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => { live = false; document.removeEventListener('visibilitychange', ask); lock?.release(); };
  }, [active]);
}
