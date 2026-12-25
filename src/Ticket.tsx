import { useEffect, useState } from 'react';
import { api, message } from './api';
import { download, safeName, ticketPng } from './qr';
import { Qr } from './ui';

export function TicketPage({ token }: { token: string }) {
  const [t, setT] = useState<{ token: string; name: string; eventName: string } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<typeof t>('GET', `/ticket/${token}`).then(setT, (e) => setError(message(e)));
  }, [token]);
  if (error) return <main className="center"><h1>Ticket not found</h1><p>{error} Ask the organizer to send it again.</p></main>;
  if (!t) return null;
  return (
    <main className="center ticket">
      <p>{t.eventName}</p>
      <h1>{t.name}</h1>
      <Qr token={t.token} label="Your check-in QR code" />
      <p>Show this code at check-in.</p>
      <button className="primary" onClick={async () => download(await ticketPng(t.token, t.name, t.eventName), `${safeName(t.name)} QR.png`)}>Save as picture</button>
    </main>
  );
}
