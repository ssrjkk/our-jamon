// Test the same allowlisted artifact the Pages workflow deploys.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repo = path.resolve(__dirname, '..', '..');
const source = path.join(repo, 'site-v2');
const rootURL = 'https://ssrjkk.github.io/our-jamon/';
const results = path.join(repo, 'shop', 'test-results');
fs.mkdirSync(results, { recursive: true });
const out = path.join(fs.mkdtempSync(path.join(results, 'pages-artifact-')), 'demo-dist');
const build = (dir, origin = '') => execFileSync(process.execPath, [path.join(repo, 'shop/scripts/build-pages-artifact.mjs')], {
  cwd: repo, env: { ...process.env, PAGES_ARTIFACT_DIR: dir, V2_CHECKOUT_ORIGIN: origin }, stdio: 'pipe',
});
build(out);
const read = (rel) => fs.readFileSync(path.join(out, rel), 'utf8');
const manifest = JSON.parse(read('__pages-artifact.json'));
const published = new Set(manifest.files.map(file => file.path));
const gitFiles = (...files) => execFileSync('git', ['ls-files', '-z', '--', ...files], { cwd: repo })
  .toString('utf8').split('\0').filter(Boolean);

test('there is one storefront at the root and an old-address redirect only', () => {
  assert.equal(manifest.storefront, 'root');
  const rootFiles = ['index.html', 'styles.css', 'app.js', 'data.js', '404.html', 'robots.txt'];
  for (const file of [...rootFiles, 'assets/checkout.js', 'site-v2/index.html']) assert.ok(published.has(file), file);
  assert.deepEqual([...published].filter(file => file.startsWith('site-v2/')), ['site-v2/index.html']);
  const other = [...published].filter(file => !rootFiles.includes(file) && file !== 'site-v2/index.html' && !file.startsWith('assets/'));
  assert.deepEqual(other, []);
  const html = fs.readFileSync(path.join(source, 'index.html'), 'utf8').replaceAll(rootURL + 'site-v2/', rootURL);
  assert.equal(read('index.html'), html);
  assert.match(html, /Выбрать хамон/);
  assert.match(html, /<script type="module" src="app\.js"><\/script>/);
  for (const file of ['styles.css', 'app.js', 'data.js', '404.html']) {
    assert.deepEqual(fs.readFileSync(path.join(out, file)), fs.readFileSync(path.join(source, file)), file);
  }
});

test('old links reach the root and retain query and hash', () => {
  const html = read('site-v2/index.html');
  assert.match(html, /href="\.\.\/">Открыть витрину/);
  const script = /<script>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  assert.ok(script, "redirect must include its script");
  for (const suffix of ['site-v2/', 'site-v2/index.html']) {
    const original = new URL(rootURL + suffix + '?utm_source=telegram#/catalog');
    let destination;
    vm.runInNewContext(script, { URL, location: {
      href: original.href, search: original.search, hash: original.hash,
      replace: (url) => { destination = url; },
    } });
    assert.equal(destination, rootURL + '?utm_source=telegram#/catalog');
  }
});

test('concept, archives and server source are not published', () => {
  const hidden = ['RELEASE.md', 'README.md', '.gitignore', 'shop/lib/orders.ts',
    'shop/app/api/orders/route.ts', 'design/editorial-concept.html'];
  for (const file of hidden) {
    assert.equal(gitFiles(file).length, 1, file);
    assert.ok(!published.has(file), file);
  }
  assert.equal(gitFiles('brand.zip', '_brand.zip').length, 0);
  assert.deepEqual([...published].filter((file) => /\.(?:ts|tsx|md|zip|sqlite|yml|yaml|map)$/i.test(file)), []);
  assert.deepEqual([...published].filter((file) => /(?:^|\/)(?:\.audit|design|scripts|test-results|node_modules)\//.test(file)), []);
});

test('all tracked storefront media and named references are present and nonempty', () => {
  const input = gitFiles('site-v2/assets').filter(file =>
    /\.(?:webp|avif|jpe?g|png|svg|gif|ico|woff2?|webm|mp4)$/i.test(file) || file === 'site-v2/assets/checkout.js');
  assert.ok(input.length >= 300, 'storefront asset coverage');
  assert.ok(manifest.refs.length >= 150, 'reference coverage');
  for (const file of new Set([...manifest.refs, ...input.map(file => file.replace(/^site-v2\//, ''))])) {
    assert.ok(published.has(file), file);
    assert.ok(fs.statSync(path.join(out, file)).size > 0, file);
  }
});

test('the root URL and social card agree; the demo remains noindex', () => {
  for (const page of ['index.html', '404.html', 'site-v2/index.html']) {
    assert.match(read(page), /<meta name="robots" content="noindex">/, page);
  }
  assert.match(read('robots.txt'), /^Disallow: \/$/m);
  assert.match(read('404.html'), /<base href="https:\/\/ssrjkk\.github\.io\/our-jamon\/">/);
  const html = read('index.html');
  assert.match(html, /<link rel="canonical" href="https:\/\/ssrjkk\.github\.io\/our-jamon\/">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/ssrjkk\.github\.io\/our-jamon\/assets\/brand\/og-card\.jpg">/);
  assert.match(html, /<meta property="og:image:width" content="1200">[\s\S]{0,200}<meta property="og:image:height" content="630">/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
});

test('only a configured HTTPS origin is passed to checkout', () => {
  const dir = path.join(path.dirname(out), 'configured');
  build(dir, 'https://shop.example.invalid');
  assert.match(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), /data-checkout-host="https:\/\/shop\.example\.invalid\/"/);
  assert.match(read('index.html'), /data-checkout-host=""/);
  assert.throws(() => build(path.join(path.dirname(out), 'invalid'), 'https://shop.example.invalid/order'), /must be an HTTPS origin/);
});
