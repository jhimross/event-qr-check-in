import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const NAME = /^checkin-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}\.db$/;

/** Returns a function that copies the database if it changed since the last copy, keeping the newest `keep`. */
export function createBackup(db, dir, keep = 40) {
  const changes = () => Number(db.prepare('SELECT total_changes() AS n').get().n);
  const people = () => Number(db.prepare('SELECT COUNT(*) AS n FROM attendees').get().n);
  let last = -1;
  return () => {
    const now = changes();
    // An empty list is not worth a copy, and must not push out older good ones.
    if (now === last || !people()) return null;
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `checkin-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, -1)}.db`);
    db.prepare('VACUUM INTO ?').run(file);
    last = now;
    for (const old of readdirSync(dir).filter((f) => NAME.test(f)).sort().slice(0, -keep)) rmSync(path.join(dir, old));
    return file;
  };
}
