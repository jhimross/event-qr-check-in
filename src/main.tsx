import '@fontsource-variable/archivo';
import './style.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { TicketPage } from './Ticket';

const ticket = location.pathname.match(/^\/ticket\/([\w-]+)/)?.[1];
// Text fitting measures the real font, so have it ready before the first render.
document.fonts.load('700 20px "Archivo Variable"').catch(() => {}).then(() => {
  createRoot(document.getElementById('root')!).render(ticket ? <TicketPage token={ticket} /> : <App />);
});
