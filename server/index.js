import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import { createApp } from './app.js';
import { createBackup } from './backup.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));

const port = Number(process.env.PORT) || 4310;
const host = process.env.HOST || '127.0.0.1';
const dataDir = process.env.DATA_DIR || path.join(root, 'data');
mkdirSync(dataDir, { recursive: true });

const { app, db } = createApp({
  dbPath: path.join(dataDir, 'checkin.db'),
  passcode: process.env.ADMIN_PASSCODE,
  mail: { file: path.join(dataDir, 'mail-account.json') },
});

const backup = createBackup(db, path.join(dataDir, 'backups'));
const tryBackup = () => { try { backup(); } catch (e) { console.error('Backup failed:', e.message); } };
tryBackup();
setInterval(tryBackup, 10 * 60_000);

const dist = path.join(root, 'dist');
app.use(express.static(dist));
app.get('/{*any}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));

app.listen(port, host, (err) => {
  if (err) throw err;
  console.log(`Event check-in is running at http://localhost:${port}`);
});
