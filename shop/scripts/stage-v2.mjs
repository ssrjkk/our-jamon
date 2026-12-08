import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const source = resolve(import.meta.dirname, '../../site-v2');
const target = resolve(import.meta.dirname, '../public/site-v2');
mkdirSync(target, { recursive: true });
for (const name of ['assets', 'app.js', 'data.js', 'styles.css']) {
  cpSync(join(source, name), join(target, name), { recursive: true });
}
const html = readFileSync(join(source, 'index.html'), 'utf8');
writeFileSync(join(target, 'index.html'), html.replace('data-checkout-host=""', 'data-checkout-host="self"'));
