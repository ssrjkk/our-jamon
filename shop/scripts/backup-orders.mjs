import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const source = path.resolve(process.env.ORDERS_DB_PATH || path.join(process.cwd(), 'data/orders.sqlite'));
const backupDir = path.resolve(process.env.BACKUP_DIR || path.dirname(source));
const output = path.resolve(process.argv[2] || path.join(backupDir, `orders-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`));
if (output === source) throw new Error('Backup output must differ from ORDERS_DB_PATH');
if (!fs.existsSync(source)) throw new Error(`Order database not found: ${source}`);
if (fs.existsSync(output)) throw new Error(`Backup already exists: ${output}`);
fs.mkdirSync(path.dirname(output), { recursive: true });
const db = new DatabaseSync(source, { readOnly: true });
try {
  db.exec(`VACUUM INTO '${output.replace(/'/g, "''")}'`);
} finally {
  db.close();
}
console.log(`SQLite backup created: ${output}`);
