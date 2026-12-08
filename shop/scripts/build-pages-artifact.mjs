// Единственный источник правды о том, что уходит на GitHub Pages.
//
// Pages раньше собирался в режиме legacy из корня репозитория, то есть публиковалось
// всё отслеживаемое: вместе с демо отдавались /shop/lib/orders.ts, /RELEASE.md и
// /brand.zip. Этот скрипт берёт только витрину — страницы, robots и два корня
// ассетов — и проверяет замыкание ссылок: картинка, не попавшая в артефакт, на живой
// демо отвечает битым кадром, а не 404, который кто-то заметит.
//
// Запуск: node scripts/build-pages-artifact.mjs
// Каталог назначения: demo-dist/ в корне репозитория, либо PAGES_ARTIFACT_DIR.
import fs from 'node:fs';
import path from 'node:path';

const repo = path.join(import.meta.dirname, '..', '..');
const out = process.env.PAGES_ARTIFACT_DIR
  ? path.resolve(process.env.PAGES_ARTIFACT_DIR)
  : path.join(repo, 'demo-dist');
const MANIFEST = '__pages-artifact.json';
const OWNER = 'our-jamon-pages-artifact';

// Страницы, которые отдаются как есть, и корни ассетов, на которые они ссылаются.
const PAGES = ['index.html', '404.html', 'robots.txt'];
const ASSET_DIRS = ['brand', 'img'];
// Новая витрина публикуется рядом со старой, по адресу /site-v2/. В артефакт идёт
// только рабочий набор: разметка, стили, исходник приложения, данные и ассеты.
// Скрипты сборки, тесты и служебные файлы остаются в репозитории и на Pages не попадают.
const SITE_V2 = 'site-v2';
const SITE_V2_FILES = ['index.html', 'styles.css', 'app.js', 'data.js'];
const SITE_V2_ASSETS = 'assets';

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
const add = (rel) => {
  const src = path.join(repo, rel);
  if (!fs.existsSync(src)) {
    console.error(`нет ${rel} — артефакт собирался бы без обязательной страницы`);
    process.exit(1);
  }
  const dst = path.join(out, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (rel === path.join(SITE_V2, 'index.html') && process.env.V2_CHECKOUT_ORIGIN) {
    const url = new URL(process.env.V2_CHECKOUT_ORIGIN);
    if (url.protocol !== 'https:' || url.href !== url.origin + '/') throw new Error('V2_CHECKOUT_ORIGIN must be an HTTPS origin');
    const html = fs.readFileSync(src, 'utf8');
    fs.writeFileSync(dst, html.replace('data-checkout-host=""', `data-checkout-host="${url.origin}/"`));
  } else {
    fs.copyFileSync(src, dst);
  }
  files.push({ path: rel.split(path.sep).join('/'), bytes: fs.statSync(dst).size });
};

for (const page of PAGES) add(page);
for (const dir of ASSET_DIRS) {
  for (const entry of fs.readdirSync(path.join(repo, dir), { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    add(path.join(entry.parentPath || path.join(repo, dir), entry.name).slice(repo.length + 1));
  }
}

for (const rel of SITE_V2_FILES) add(path.join(SITE_V2, rel));
const v2Assets = path.join(repo, SITE_V2, SITE_V2_ASSETS);
if (!fs.existsSync(v2Assets)) {
  console.error(`нет ${SITE_V2}/${SITE_V2_ASSETS} — витрина /site-v2/ осталась бы без картинок и шрифтов`);
  process.exit(1);
}
for (const entry of fs.readdirSync(v2Assets, { withFileTypes: true, recursive: true })) {
  if (!entry.isFile()) continue;
  add(path.join(entry.parentPath || v2Assets, entry.name).slice(repo.length + 1));
}

const published = new Set(files.map((f) => f.path));
// Список ссылок кладётся в манифест: гейт проверяет замыкание по нему, и свип живёт
// в одном месте. Дублировать разбор разметки во втором файле — значит получать две
// проверки, которые расходятся молча.
const allRefs = new Set();
const missing = [];
for (const page of PAGES.filter((name) => name.endsWith('.html'))) {
  const text = fs.readFileSync(path.join(out, page), 'utf8');
  for (const ref of ссылки(text)) {
    allRefs.add(ref);
    if (!published.has(ref)) missing.push(`${page} → ${ref}`);
  }
}

// Замыкание ссылок внутри site-v2 считается от его собственного корня: под /site-v2/
// каждый путь обязан вести в /site-v2/assets/..., а не в корень сайта. Абсолютные
// ссылки от корня ловим отдельно — нормализация их «починит» молча.
const siteV2Refs = new Set();
const rootRelative = [];
for (const rel of SITE_V2_FILES) {
  const text = fs.readFileSync(path.join(out, SITE_V2, rel), 'utf8');
  for (const m of text.matchAll(/(?:src|href)="(\/(?!\/)[^"]*)"/g)) rootRelative.push(`${rel} → ${m[1]}`);
  for (const m of text.matchAll(/url\((['"]?)(\/(?!\/)[^)'"]+)\1\)/g)) rootRelative.push(`${rel} → ${m[2]}`);
  for (const ref of ссылки(text)) {
    if (ref.startsWith('../')) {
      rootRelative.push(`${rel} → ${ref}`);
      continue;
    }
    const full = `${SITE_V2}/${ref}`;
    siteV2Refs.add(full);
    allRefs.add(full);
    if (!published.has(full)) missing.push(`${SITE_V2}/${rel} → ${ref}`);
  }
}
if (rootRelative.length) {
  console.error(`site-v2 ссылается от корня сайта — под /site-v2/ это 404:\n  ${rootRelative.slice(0, 12).join('\n  ')}`);
  console.error('Переведи ссылки на относительные (assets/...), чтобы подкаталог работал.');
  process.exit(1);
}
if (missing.length) {
  console.error(`в артефакт не попал ${missing.length} ассет(а), на демо это битая ссылка:\n  ${missing.slice(0, 12).join('\n  ')}`);
  console.error('Добавь корень в ASSET_DIRS или положи файл в brand/ либо img/.');
  process.exit(1);
}

const bytes = files.reduce((sum, f) => sum + f.bytes, 0);
fs.writeFileSync(path.join(out, MANIFEST), JSON.stringify({
  owner: OWNER,
  version: 1,
  files,
  refs: [...allRefs].sort(),
  siteV2: {
    root: SITE_V2,
    files: [...SITE_V2_FILES, `${SITE_V2_ASSETS}/`],
    refs: [...siteV2Refs].sort(),
  },
  total: files.length,
  bytes,
}, null, 2));
const v2Count = files.filter((f) => f.path.startsWith(`${SITE_V2}/`)).length;
console.log(`артефакт Pages: ${files.length} файлов (site-v2: ${v2Count}), ${allRefs.size} названных ассетов, ${(bytes / 1024).toFixed(0)} КБ в ${path.relative(repo, out)}`);
