// GitHub Pages обязан отдавать только демо-витрину. Пока Pages собирался в режиме legacy
// из корня репозитория, по адресу витрины жил и исходник движка: /shop/lib/orders.ts,
// /shop/app/api/orders/route.ts, /RELEASE.md, /brand.zip. Гейт собирает артефакт тем же
// скриптом, который запускает workflow, и сверяет именно его: список путей, побайтовую
// идентичность страниц, замыкание ссылок и то, что закрытие от индексации попало в
// опубликованный файл, а не осталось только в рабочем дереве.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { root } = require('./helpers.cjs');
const repo = path.join(root, '..');
fs.mkdirSync(path.join(root, 'test-results'), { recursive: true });
const out = path.join(fs.mkdtempSync(path.join(root, 'test-results', 'pages-artifact-')), 'demo-dist');

execFileSync(process.execPath, [path.join(root, 'scripts', 'build-pages-artifact.mjs')], {
  cwd: root,
  env: { ...process.env, PAGES_ARTIFACT_DIR: out },
  stdio: 'pipe',
});

const manifest = JSON.parse(fs.readFileSync(path.join(out, '__pages-artifact.json'), 'utf8'));
const published = new Set(manifest.files.map((file) => file.path));
const read = (rel) => fs.readFileSync(path.join(out, rel), 'utf8');
const digest = (abs) => crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');

const gitFiles = (prefix) => execFileSync('git', ['-c', 'core.quotePath=false', 'ls-files', '-z', '--', prefix], { cwd: repo })
  .toString('utf8').split('\0').filter(Boolean);

test('артефакт Pages состоит только из витрины', () => {
  assert.ok(published.size >= 150, `в артефакте ${published.size} файлов — сборка не состоялась`);
  const allowed = /^(?:index\.html|404\.html|robots\.txt|(?:brand|img)\/.+|site-v2\/(?:index\.html|styles\.css|app\.js|data\.js|assets\/.+))$/;
  const extra = [...published].filter((file) => !allowed.test(file));
  assert.deepEqual(extra, [], `в публичный артефакт попали лишние пути: ${extra.slice(0, 8).join(', ')}`);
});

test('архивы бренда не публикуются и больше не лежат в git', () => {
  for (const file of ['brand.zip', '_brand.zip']) {
    assert.equal(gitFiles(file).length, 0, `${file} снова попал в git — архив вернулся в историю`);
    assert.ok(!published.has(file), `${file} отдаётся на адресе витрины`);
  }
});

test('исходник движка не публикуется, хотя лежит в git', () => {
  const hidden = ['RELEASE.md', 'README.md', '.gitignore', 'shop/lib/orders.ts', 'shop/app/api/orders/route.ts'];
  for (const file of hidden) {
    assert.ok(gitFiles(file).length === 1, `${file} должен быть отслеживаемым — иначе проверка ничего не доказывает`);
    assert.ok(!published.has(file), `${file} отдается на адресе витрины`);
  }
  const served = [...published].filter((file) => /\.(?:ts|tsx|md|zip|sqlite)$/i.test(file));
  assert.deepEqual(served, [], `в артефакте остались исходники или архивы: ${served.slice(0, 6).join(', ')}`);
});

test('ни один ассет из git не теряется при сборке', () => {
  for (const dir of ['brand', 'img']) {
    const tracked = gitFiles(dir);
    assert.ok(tracked.length >= 10, `в ${dir} отслеживается ${tracked.length} файлов — свип теряет опору`);
    const dropped = tracked.filter((file) => !published.has(file));
    assert.deepEqual(dropped, [], `не скопировано в артефакт: ${dropped.slice(0, 8).join(', ')}`);
  }
});

// site-v2 живёт рядом со старой витриной, поэтому его границы проверяются отдельно:
// в /site-v2/ не должно быть ни сборочных скриптов, ни тестов, ни служебных файлов.
test('site-v2 публикуется только рабочим набором', () => {
  const allowedFiles = new Set(['site-v2/index.html', 'site-v2/styles.css', 'site-v2/app.js', 'site-v2/data.js']);
  const siteFiles = [...published].filter((file) => file.startsWith('site-v2/'));
  assert.ok(siteFiles.length >= 300, `в артефакте ${siteFiles.length} файлов site-v2 — ассеты не скопировались`);
  for (const required of allowedFiles) assert.ok(published.has(required), `${required} не попал в артефакт`);

  const extra = siteFiles.filter((file) => !allowedFiles.has(file) && !/^site-v2\/assets\/.+/.test(file));
  assert.deepEqual(extra, [], `в /site-v2/ попали лишние пути: ${extra.slice(0, 8).join(', ')}`);

  const junk = siteFiles.filter(
    (file) => /(?:^|\/)(?:\.audit|scripts|test-results|node_modules)\//.test(file) || /\.(?:map|md|zip|ts|tsx|json|yml|yaml)$/i.test(file),
  );
  assert.deepEqual(junk, [], `в /site-v2/ остались скрипты или служебные файлы: ${junk.slice(0, 8).join(', ')}`);
  assert.ok(!siteFiles.some((file) => file.endsWith('app.min.js')), 'в артефакт попал отдельный минифицированный бандл');
  assert.match(read('site-v2/index.html'), /<script type="module" src="app\.js"><\/script>/, 'site-v2 грузит не app.js');
});

test('все файлы site-v2/assets доходят до артефакта', () => {
  const assetsRoot = path.join(repo, 'site-v2', 'assets');
  assert.ok(fs.existsSync(assetsRoot), 'нет site-v2/assets — проверять нечего');
  const files = [];
  for (const entry of fs.readdirSync(assetsRoot, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) files.push(path.relative(repo, path.join(entry.parentPath || assetsRoot, entry.name)).split(path.sep).join('/'));
  }
  assert.ok(files.length >= 300, `в site-v2/assets ${files.length} файлов — гейт потерял опору`);
  const dropped = files.filter((file) => !published.has(file));
  assert.deepEqual(dropped, [], `не скопировано в артефакт: ${dropped.slice(0, 8).join(', ')}`);
});

test('site-v2 не ссылается на корень сайта', () => {
  const rootRefs = [];
  for (const rel of ['index.html', 'styles.css', 'app.js', 'data.js']) {
    const text = read(`site-v2/${rel}`);
    for (const m of text.matchAll(/(?:src|href)="(\/(?!\/)[^"]*)"/g)) rootRefs.push(`${rel} → ${m[1]}`);
    for (const m of text.matchAll(/url\((['"]?)(\/(?!\/)[^)'"]+)\1\)/g)) rootRefs.push(`${rel} → ${m[2]}`);
  }
  assert.deepEqual(rootRefs, [], `под /site-v2/ эти ссылки уйдут в корень и дадут 404: ${rootRefs.slice(0, 8).join(', ')}`);
});

test('site-v2 в артефакте побайтово равен репозиторию', () => {
  for (const rel of ['index.html', 'styles.css', 'app.js', 'data.js']) {
    assert.equal(digest(path.join(out, 'site-v2', rel)), digest(path.join(repo, 'site-v2', rel)), `site-v2/${rel}: в артефакт попало не то, что в репозитории`);
  }
});

test('манифест site-v2 называет только свои ассеты', () => {
  assert.ok(manifest.siteV2, 'в манифесте нет блока siteV2');
  assert.deepEqual(manifest.siteV2.files, ['index.html', 'styles.css', 'app.js', 'data.js', 'assets/']);
  assert.ok(Array.isArray(manifest.siteV2.refs) && manifest.siteV2.refs.length >= 150,
    `site-v2 назвал ${manifest.siteV2.refs ? manifest.siteV2.refs.length : 0} ассетов — проверка ничего не подтверждает`);
  const broken = manifest.siteV2.refs.filter((ref) => !published.has(ref));
  assert.deepEqual(broken, [], `под /site-v2/ эти ссылки ведут в пустоту: ${broken.slice(0, 8).join(', ')}`);
  const foreign = manifest.siteV2.refs.filter((ref) => !/^site-v2\/(?:assets\/.+|index\.html|styles\.css|app\.js|data\.js)$/.test(ref));
  assert.deepEqual(foreign, [], `site-v2 ссылается за свои пределы: ${foreign.slice(0, 8).join(', ')}`);
});

test('опубликованные страницы побайтово равны файлам из репозитория', () => {
  for (const page of ['index.html', '404.html', 'robots.txt']) {
    assert.equal(digest(path.join(out, page)), digest(path.join(repo, page)), `${page}: в артефакт попало не то, что в репозитории`);
  }
});

// Демо содержит неподтверждённые цены и тестовую оплату: индексировать его нельзя, пока
// не заработал боевой магазин. Проверяется ровно то, что отдаёт Pages.
test('демо закрыто от индексации в опубликованном виде', () => {
  for (const page of ['index.html', '404.html', 'site-v2/index.html']) {
    assert.match(read(page), /<meta name="robots" content="noindex">/, `${page}: в артефакте нет noindex`);
  }
  assert.match(read('404.html'), /<base href="\/our-jamon\/">/, 'вложенный 404 не должен ломать относительные ассеты');
  // Второй витрине соцпревью нужно абсолютным адресом: под /site-v2/ относительный
  // og:image мессенджеры трактуют от корня домена и показывают пустую карточку.
  const v2 = read('site-v2/index.html');
  assert.match(v2, /<link rel="canonical" href="https:\/\/ssrjkk\.github\.io\/our-jamon\/site-v2\/">/,
    'site-v2: canonical не указывает на собственную страницу');
  assert.match(v2, /<meta property="og:image" content="https:\/\/ssrjkk\.github\.io\/our-jamon\/site-v2\/assets\/brand\/og-card\.jpg">/,
    'site-v2: og:image не абсолютный или смотрит не на og-карточку');
  assert.match(v2, /<meta property="og:image:width" content="1200">[\s\S]{0,200}<meta property="og:image:height" content="630">/,
    'site-v2: у og:image нет честных 1200×630');
  assert.match(v2, /<meta name="twitter:card" content="summary_large_image">/, 'site-v2: нет twitter-карточки');
  const rules = read('robots.txt').split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  assert.ok(rules.includes('Disallow: /'), `robots.txt в артефакте не закрывает витрину: ${rules.join(' | ')}`);
});

test('баннер демо в опубликованной странице называет вещи своими именами', () => {
  const html = read('index.html');
  assert.match(html, /<aside class="site-demo-notice"[^>]*>[\s\S]{0,400}?Без реальной оплаты и отправки заказов\./,
    'демо-баннер в артефакте больше не говорит «Без реальной оплаты и отправки заказов»');
  assert.match(html, /\.site-demo-notice \{[^}]*background:\s*var\(--cured-ruby\)/,
    'баннер снова бледный: подложка не фирменным рубином');
  assert.match(html, /\.site-demo-notice \{[^}]*color:\s*var\(--fat-white\)/,
    'текст баннера не выбран контрастным токеном');
});

// Замыкание считается тем же свипом, что и сборка (манифест артефакта), а не вторым
// проходом по разметке: два независимых разбора расходятся молча.
test('каждый названный демо-ассет лежит в артефакте', () => {
  assert.ok(Array.isArray(manifest.refs) && manifest.refs.length >= 100,
    `свип назвал ${manifest.refs ? manifest.refs.length : 0} ассетов — проверка ничего не подтверждает`);
  const broken = manifest.refs.filter((ref) => !published.has(ref));
  assert.deepEqual(broken, [], `на демо эти ссылки ведут в пустоту: ${broken.slice(0, 8).join(', ')}`);
  const foreign = manifest.refs.filter(
    (ref) => !/^(?:brand|img)\//.test(ref) && !/^site-v2\/(?:assets\/.+|index\.html|styles\.css|app\.js|data\.js)$/.test(ref),
  );
  assert.deepEqual(foreign, [], `демо ссылается на ассеты вне витрины: ${foreign.slice(0, 8).join(', ')}`);
});
