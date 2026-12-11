// Publish only the agreed storefront, not the demo history or repository source.
import fs from 'node:fs';
import path from 'node:path';

const repo = path.join(import.meta.dirname, '..', '..');
const out = process.env.PAGES_ARTIFACT_DIR
  ? path.resolve(process.env.PAGES_ARTIFACT_DIR)
  : path.join(repo, 'demo-dist');
const MANIFEST = '__pages-artifact.json';
const OWNER = 'our-jamon-pages-artifact';

const SOURCE = 'site-v2';
const PAGES = ['index.html', 'styles.css', 'app.js', 'data.js', '404.html'];
const PUBLIC_ROOT = 'https://ssrjkk.github.io/our-jamon/';
const OLD_PUBLIC_ROOT = PUBLIC_ROOT + 'site-v2/';

const ABSOLUTE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;
const ASSET_FILE = /\.(?:webp|avif|jpe?g|png|svg|gif|ico|woff2?|css|js|webm|mp4)$/i;
// Пути ассетов живут не только в src/href: каталог в index.html держит `image:
// 'img/nf-00000185.webp'`, и без этого свипа проверка видела бы 27 ссылок вместо 172.
// Кавычки и скобки в класс путей не попадают, поэтому склейки вида `' + product.image + '`
// не превращаются в несуществующий файл.
const ПУТЬ = new RegExp(`["'(](/?(?:img|brand|fonts|assets)/[^"'()\\\\,\\s]+\\.(?:webp|avif|jpe?g|png|svg|gif|ico|woff2?|css|js|webm|mp4))`, 'gi');

/** Все относительные ссылки на файлы из разметки страницы, включая кандидаты srcset. */
function ссылки(text) {
  const found = new Set();
  const push = (raw) => {
    if (!raw) return;
    const url = raw.trim().split(/\s+/)[0].split('#')[0].split('?')[0];
    if (!url || ABSOLUTE.test(url) || /\s/.test(url) || !ASSET_FILE.test(url)) return;
    found.add(url.replace(/^\.?\//, ''));
  };
  for (const m of text.matchAll(/(?:src|href)="([^"]+)"/g)) push(m[1]);
  for (const m of text.matchAll(/url\((['"]?)([^)'"]+)\1\)/g)) push(m[2]);
  for (const m of text.matchAll(ПУТЬ)) push(m[1]);
  for (const m of text.matchAll(/srcset="([^"]+)"/g)) for (const part of m[1].split(',')) push(part);
  return [...found].sort();
}

function assertNotOurDir(dir) {
  const resolvedRepo = fs.realpathSync(repo);
  const resolved = path.resolve(dir);
  if (resolved === resolvedRepo || !resolved.startsWith(resolvedRepo + path.sep)) {
    console.error(`${dir} находится вне репозитория — удалять нечего, уходим.`);
    process.exit(1);
  }
  if (!fs.existsSync(resolved)) return;
  if (fs.lstatSync(resolved).isSymbolicLink()) {
    console.error(`${resolved} — символическая ссылка; удаление запрещено.`);
    process.exit(1);
  }
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(resolved, MANIFEST), 'utf8')); } catch { /* нет манифеста */ }
  if (!manifest || manifest.owner !== OWNER || manifest.version !== 1) {
    console.error(`${resolved} существует, но не был создан этой версией скрипта — удалять нечего, уходим.`);
    process.exit(1);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

assertNotOurDir(out);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, MANIFEST), JSON.stringify({ owner: OWNER, version: 1, partial: true, files: [] }));

const files = [];
const publish = (rel, content) => {
  const dst = path.join(out, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, content);
  files.push({ path: rel.split(path.sep).join('/'), bytes: fs.statSync(dst).size });
};
const readSource = (rel) => fs.readFileSync(path.join(repo, SOURCE, rel));

for (const rel of PAGES) {
  if (rel !== 'index.html') {
    publish(rel, readSource(rel));
    continue;
  }
  let html = readSource(rel).toString('utf8').replaceAll(OLD_PUBLIC_ROOT, PUBLIC_ROOT);
  if (process.env.V2_CHECKOUT_ORIGIN) {
    const url = new URL(process.env.V2_CHECKOUT_ORIGIN);
    if (url.protocol !== 'https:' || url.href !== url.origin + '/') {
      throw new Error('V2_CHECKOUT_ORIGIN must be an HTTPS origin');
    }
    html = html.replace('data-checkout-host=""', `data-checkout-host="${url.origin}/"`);
  }
  publish(rel, html);
}
publish('robots.txt', fs.readFileSync(path.join(repo, 'robots.txt')));

const assetsRoot = path.join(repo, SOURCE, 'assets');
for (const entry of fs.readdirSync(assetsRoot, { withFileTypes: true, recursive: true })) {
  if (!entry.isFile()) continue;
  const abs = path.join(entry.parentPath || assetsRoot, entry.name);
  const rel = path.relative(path.join(repo, SOURCE), abs);
  // Code is admitted only for the one module imported by the storefront.
  if (!/\.(?:webp|avif|jpe?g|png|svg|gif|ico|woff2?|webm|mp4)$/i.test(rel) &&
      rel.split(path.sep).join('/') !== 'assets/checkout.js') continue;
  publish(rel, fs.readFileSync(abs));
}

// Keep previously shared links working, but do not publish a second shop.
publish('site-v2/index.html', `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><link rel="canonical" href="${PUBLIC_ROOT}">
<title>Наш Хамон — новый адрес витрины</title>
<script>
  const target = new URL('../', location.href);
  target.search = location.search;
  target.hash = location.hash;
  location.replace(target.href);
</script></head><body><a href="../">Открыть витрину «Наш Хамон»</a></body></html>`);

const published = new Set(files.map((f) => f.path));
const allRefs = new Set(['assets/checkout.js', 'assets/brand/og-card.jpg']);
const broken = [];
for (const rel of PAGES) {
  const source = fs.readFileSync(path.join(out, rel), 'utf8');
  // Assets must work under the GitHub project prefix (/our-jamon/).
  for (const m of source.matchAll(/(?:src|href|srcset)="(\/(?!\/)[^"]*)"|url\((['"]?)(\/(?!\/)[^)'"]+)\2\)/g)) {
    broken.push(`${rel} → ${m[1] || m[3]}`);
  }
  for (const ref of ссылки(source)) {
    if (ref.startsWith('../')) broken.push(`${rel} → ${ref}`);
    allRefs.add(ref);
  }
}
for (const ref of allRefs) if (!published.has(ref)) broken.push(ref);
if (broken.length) {
  throw new Error(`Битые ссылки в витрине Pages: ${broken.slice(0, 12).join(', ')}`);
}

const bytes = files.reduce((sum, f) => sum + f.bytes, 0);
fs.writeFileSync(path.join(out, MANIFEST), JSON.stringify({
  owner: OWNER, version: 1, storefront: 'root', files,
  refs: [...allRefs].sort(), total: files.length, bytes,
}, null, 2));
console.log(`артефакт Pages: ${files.length} файлов, ${allRefs.size} ссылок на ассеты, одна витрина в корне`);
