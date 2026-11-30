import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const backup = path.resolve(process.argv[2] || '');
if (!backup || !fs.existsSync(backup)) throw new Error(`Backup file not found: ${backup}`);

function inspectDatabase(filename) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orders'").get();
    if (!table) throw new Error('Backup does not contain the orders table');
    const check = db.prepare('PRAGMA quick_check').get();
    if (check.quick_check !== 'ok') throw new Error(`SQLite quick_check failed: ${check.quick_check}`);
    const violations = db.prepare('PRAGMA foreign_key_check').all();
    if (violations.length) throw new Error(`SQLite foreign_key_check failed: ${JSON.stringify(violations)}`);
    const rows = db.prepare('SELECT id, payload FROM orders').all();
    for (const row of rows) {
      const id = String(row.id);
      let payload;
      try { payload = JSON.parse(String(row.payload)); } catch { throw new Error(`Invalid order JSON: ${id}`); }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.id !== id
        || !['awaiting_confirmation', 'awaiting_payment', 'paid', 'fulfilled', 'cancelled'].includes(payload.status)
        || !Array.isArray(payload.items)) throw new Error(`Invalid order payload: ${id}`);
    }
    return rows.length;
  } finally {
    db.close();
  }
}

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const expectedOrders = inspectDatabase(backup);
const restoreDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nash-hamon-restore-'));
const restoredDatabase = path.join(restoreDir, 'orders.sqlite');
fs.copyFileSync(backup, restoredDatabase);
fs.chmodSync(restoredDatabase, 0o600);

let child;
let exited;
let output = '';
try {
  if (process.getuid?.() === 0) {
    fs.chownSync(restoreDir, 1000, 1000);
    fs.chownSync(restoredDatabase, 1000, 1000);
    process.setgroups?.([]);
    process.setgid(1000);
    process.setuid(1000);
  }

  const port = await availablePort();
  child = spawn(process.execPath, ['server.js'], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH || '',
      HOME: '/home/node',
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      SHOP_MODE: 'demo',
      SHOP_URL: `http://127.0.0.1:${port}`,
      ORDERS_DB_PATH: restoredDatabase,
      ORDERS_LEGACY_PATH: '',
      ONEC_API_URL: '',
      ONEC_TOKEN: '',
      ONEC_IMAGE_ORIGINS: '',
      PII_RETENTION_DAYS: '36500',
      TRUST_PROXY_HEADERS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  exited = new Promise((resolve) => child.once('exit', resolve));
  const capture = (chunk) => {
    output = `${output}${chunk}`.slice(-65536);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);

  let healthy = false;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(2000),
      });
      if (response.ok) {
        const health = await response.json();
        healthy = health.status === 'ok' && health.database === 'ok';
      }
    } catch {
      healthy = false;
    }
    if (healthy) break;
    await delay(500);
  }
  if (!healthy) throw new Error('Restored application did not pass /api/health within 60 seconds');

  const restoredOrders = inspectDatabase(restoredDatabase);
  if (restoredOrders !== expectedOrders) {
    throw new Error(`Order count changed during restore: ${expectedOrders} -> ${restoredOrders}`);
  }
  console.log(`Restore drill passed: ${expectedOrders} orders, integrity and health OK`);
} catch (error) {
  if (output) error.message += `\n${output}`;
  throw error;
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    await Promise.race([exited, delay(5000)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await Promise.race([exited, delay(5000)]);
    }
  }
  fs.rmSync(restoreDir, { recursive: true, force: true });
}
