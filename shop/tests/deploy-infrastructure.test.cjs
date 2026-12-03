const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sqlite = require('node:sqlite');
const { execFileSync } = require('node:child_process');
const { root } = require('./helpers.cjs');

const repo = path.join(root, '..');
const deploy = path.join(repo, 'deploy');
const read = (name) => fs.readFileSync(path.join(deploy, name), 'utf8');

test('Compose держит app в приватной сети, SQLite в томе, а наружу выводит только Caddy', () => {
  const compose = read('docker-compose.yml');
  assert.match(compose, /container_name: nash-hamon/);
  assert.match(compose, /nash-hamon-data:\/app\/data/);
  assert.match(compose, /expose:\s*\n\s*- "3000"/);
  assert.doesNotMatch(compose, /- "3000:3000"/);
  assert.match(compose, /- "80:80"/);
  assert.match(compose, /- "443:443"/);
  assert.match(compose, /condition: service_healthy/);
  assert.match(compose, /restart: unless-stopped/);
  assert.match(compose, /read_only: true/, 'app пишет в корень контейнера');
  assert.match(compose, /tmpfs:[\s\S]*?\/tmp/, 'app не получил изолированный /tmp');
  assert.match(compose, /cap_drop:[\s\S]*?- ALL/, 'app сохраняет capabilities по умолчанию');
  assert.match(compose, /no-new-privileges:true/, 'app не запретил повышение привилегий');
  assert.match(compose, /max-size: "10m"/);
  assert.match(compose, /TRUST_PROXY_HEADERS: "1"/);
});

test('Caddy выдаёт TLS, перезаписывает proxy headers и скрывает токены в логах', () => {
  const caddy = read('Caddyfile');
  assert.match(caddy, /email \{\$CADDY_EMAIL\}/);
  assert.match(caddy, /\{\$DOMAIN\}/);
  assert.match(caddy, /reverse_proxy app:3000/);
  assert.match(caddy, /header_up X-Forwarded-For \{http\.request\.remote\.host\}/);
  assert.match(caddy, /header_up X-Real-IP \{http\.request\.remote\.host\}/);
  assert.match(caddy, /max_size 1MB/);
  assert.match(caddy, /Strict-Transport-Security/);
  assert.match(caddy, /request>uri query/);
  assert.match(caddy, /replace token REDACTED/);
  assert.match(caddy, /replace ticket REDACTED/);
  assert.match(caddy, /mode 0600/);
  assert.match(caddy, /roll_size 10MiB/);
});

test('production deploy запускается только после успешного CI и использует SHA-образ', () => {
  const workflow = fs.readFileSync(path.join(repo, '.github', 'workflows', 'deploy.yml'), 'utf8');
  assert.match(workflow, /workflow_run:/);
  assert.match(workflow, /workflows: \["CI"\]/);
  assert.match(workflow, /types: \[completed\]/);
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /vars\.DEPLOY_ENABLED == 'true'/);
  assert.match(workflow, /echo "VPS_PORT=\$\{VPS_PORT:-22\}" >> "\$GITHUB_ENV"/);
  assert.match(workflow, /sort_by\(\.id\) \| last/);
  const codeql = fs.readFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(codeql, /analyze-actions:/, 'CodeQL actions не входит в CI');
  assert.match(codeql, /analyze-javascript-typescript:/, 'CodeQL JavaScript/TypeScript не входит в CI');
  assert.match(codeql, /name: Analyze \(actions\)/);
  assert.match(codeql, /name: Analyze \(javascript-typescript\)/);
  assert.match(codeql, /languages: actions/);
  assert.match(codeql, /languages: javascript-typescript/);
  assert.match(codeql, /security-events: write/);
  assert.match(codeql, /needs: \[analyze-actions, analyze-javascript-typescript\]/, 'обязательный gates не зависит от CodeQL');
  assert.match(codeql, /if: \$\{\{ always\(\) \}\}/, 'gates может быть пропущен вместо честного fail при отказе CodeQL');
  assert.match(codeql, /needs\.analyze-actions\.result/, 'gates не проверяет результат CodeQL actions');
  assert.match(codeql, /needs\.analyze-javascript-typescript\.result/, 'gates не проверяет результат CodeQL JavaScript');
  assert.match(workflow, /checks: read/);
  assert.match(workflow, /packages: write/);
  assert.match(workflow, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(workflow, /github\.event\.workflow_run\.event == 'push'/);
  assert.match(workflow, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(workflow, /github\.event\.workflow_run\.head_branch == 'main'/);
  assert.match(workflow, /Require production URL and green CodeQL/);
  assert.match(workflow, /for check in 'Analyze \(actions\)' 'Analyze \(javascript-typescript\)'/);
  assert.match(workflow, /SHOP_URL=\$\{\{ vars\.PRODUCTION_URL \}\}/);
  assert.match(workflow, /ghcr\.io\/\$\{\{ github\.repository \}\}:\$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
  assert.match(workflow, /bash '\$RELEASE_DIR\/deploy\.sh'/);
  assert.doesNotMatch(workflow, /workflow_dispatch:/);
});

// В gates рабочий каталог — shop, а каталога нет до выгрузки. Guard результата CodeQL
// до checkout падал с «No such file or directory» за 2 секунды: задача краснела, не дойдя
// ни до проверки результата, ни до тестов (это и убило gates в PR #17).
test('gates выгружает репозиторий раньше, чем проверяет результат CodeQL', () => {
  const ci = fs.readFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), 'utf8');
  const начало = ci.indexOf('\n  gates:');
  const конец = ci.indexOf('\n  build:', начало);
  assert.ok(начало >= 0 && конец > начало, 'в CI нет изолируемой задачи gates — гейт потерял опору');
  const задача = ci.slice(начало, конец);
  assert.match(задача, /working-directory: shop/, 'gates больше не собирается из подкаталога — проверку порядка шагов пора пересматривать');
  const выгрузка = задача.search(/actions\/checkout@v\d+/);
  const guard = задача.indexOf('name: Require green CodeQL');
  assert.ok(выгрузка >= 0, 'в gates нет выгрузки репозитория');
  assert.ok(guard >= 0, 'в gates нет шага проверки результата CodeQL');
  assert.ok(выгрузка < guard, 'guard CodeQL идёт до checkout и упадёт в несуществующем рабочем каталоге');
  const npm = задача.indexOf('npm ci');
  assert.ok(npm > guard, 'тесты стартуют до проверки результата CodeQL — красный сканер останется незамеченным');
});

test('e2e в CI прогоняет весь корпус, а не обрывается на трёх падениях', () => {
  const ci = fs.readFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), 'utf8');
  const начало = ci.indexOf('\n  e2e:');
  const конец = ci.indexOf('\n  docker:', начало);
  assert.ok(начало >= 0 && конец > начало, 'в CI нет изолируемой задачи e2e — гейт потерял опору');
  const задача = ci.slice(начало, конец);
  // Конфиг держит maxFailures: 3 ради скорости локальной разработки, но в CI такой bailout
  // прячет масштаб поломки: после трёх падений оставшиеся тесты не запускались вовсе.
  assert.match(задача, /npx playwright test --max-failures=0/,
    'e2e вернулся к bailout конфига: красный прогон показывает три падения вместо полного списка');
});

test('production env validation rejects request-time configuration errors before SSH', () => {
  const workflow = fs.readFileSync(path.join(repo, '.github', 'workflows', 'deploy.yml'), 'utf8');
  assert.match(workflow, /for key in 'FREE_DELIVERY_FROM', 'DELIVERY_CDEK_RUB', 'DELIVERY_YANDEX_RUB', 'DELIVERY_DRIVEE_RUB'/,
    'непроверенные тарифы доставки доедут до запросов и уронят корзину');
  assert.match(workflow, /must be a non-negative integer/, 'отрицательная или дробная сумма не названа ошибкой деплоя');
  assert.match(workflow, /RESERVATION_TTL_HOURS must be a positive integer/, 'TTL резерва не проверяется до запуска');
  assert.match(workflow, /MAX_UNPAID_RESERVED_PIECES must be a positive integer/, 'лимит резервов не проверяется до запуска');
  assert.match(workflow, /TBANK_VAT must be one of/, 'неизвестная ставка НДС не проверяется до выписки чека');
  assert.match(workflow, /ONEC_API_URL must be an absolute HTTPS URL without credentials/, 'битый адрес 1С не проверяется до публикации');
});

test('deploy script проверяет health и откатывает образ вместе с Compose и Caddy', () => {
  const script = read('deploy.sh');
  assert.match(script, /current-image/);
  assert.match(script, /PREVIOUS_COMPOSE/);
  assert.match(script, /PREVIOUS_CADDY/);
  assert.match(script, /docker compose -p nash-hamon pull app caddy/);
  assert.match(script, /\/api\/health/);
  assert.match(script, /export SHOP_IMAGE="\$previous"/);
  assert.match(script, /healthcheck failed after deploy/);
  assert.match(script, /systemd units differ from release/);
  assert.match(script, /provision-vps\.sh as root/);
});

test('backup защищает ПДн, требует offsite копию и применяет retention после проверки', () => {
  const script = read('backup.sh');
  assert.match(script, /umask 077/);
  assert.match(script, /install -d -m 700/);
  assert.match(script, /chmod 600/);
  assert.match(script, /node scripts\/backup-orders\.mjs/);
  assert.match(script, /docker cp/);
  assert.match(script, /restore-test\.sh/);
  assert.match(script, /RCLONE_REMOTE is required for offsite backups/);
  assert.match(script, /export RCLONE_CONFIG/);
  assert.match(script, /rclone config not found/);
  assert.match(script, /rclone copyto/);
  assert.match(script, /rclone check/);
  assert.match(script, /rclone delete --min-age/);
  assert.match(script, /rclone copyto[\s\S]*rclone check[\s\S]*rclone delete[\s\S]*mv "\$STAGED_FILE" "\$BACKUP_FILE"/);
  assert.match(script, /-mtime \+"\$RETENTION_DAYS"/);
  assert.match(script, /flock -n 9/);
});

test('restore drill запускает изолированное приложение и сверяет целостность и число заказов', () => {
  const wrapper = read('restore-test.sh');
  const verifier = fs.readFileSync(path.join(root, 'scripts', 'verify-orders-backup.mjs'), 'utf8');
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(wrapper, /--network none/);
  assert.match(wrapper, /--cap-drop=ALL/);
  assert.match(wrapper, /--cap-add=CHOWN/);
  assert.match(wrapper, /--cap-add=SETUID/);
  assert.match(wrapper, /--cap-add=SETGID/);
  assert.match(wrapper, /verify-orders-backup\.mjs/);
  assert.match(dockerfile, /COPY .*verify-orders-backup\.mjs/);
  assert.match(verifier, /PRAGMA quick_check/);
  assert.match(verifier, /PRAGMA foreign_key_check/);
  assert.match(verifier, /\/api\/health/);
  assert.match(verifier, /Order count changed during restore/);

  fs.mkdirSync(path.join(root, 'test-results'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'test-results', 'restore-drill-'));
  const backup = path.join(dir, 'orders.sqlite');
  const db = new sqlite.DatabaseSync(backup);
  db.exec('PRAGMA foreign_keys = ON; CREATE TABLE orders (id TEXT PRIMARY KEY, payload TEXT NOT NULL); CREATE TABLE reservations (order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE);');
  db.prepare('INSERT INTO orders VALUES (?, ?)').run('NH-RESTORE', JSON.stringify({ id: 'NH-RESTORE', status: 'paid', items: [] }));
  db.prepare('INSERT INTO reservations VALUES (?)').run('NH-RESTORE');
  db.close();
  fs.writeFileSync(path.join(dir, 'server.js'), `require('node:http').createServer((request, response) => { response.writeHead(request.url === '/api/health' ? 200 : 404, { 'content-type': 'application/json' }); response.end(JSON.stringify(request.url === '/api/health' ? { status: 'ok', database: 'ok' } : {})); }).listen(Number(process.env.PORT), '127.0.0.1');\n`);
  fs.chmodSync(dir, 0o755);
  try {
    const output = execFileSync(process.execPath, [path.join(root, 'scripts', 'verify-orders-backup.mjs'), backup], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 90000,
      stdio: 'pipe',
    });
    assert.match(output, /Restore drill passed: 1 orders, integrity and health OK/);
    const corrupted = new sqlite.DatabaseSync(backup);
    corrupted.prepare('UPDATE orders SET payload = ? WHERE id = ?').run('{', 'NH-RESTORE');
    corrupted.close();
    assert.throws(() => execFileSync(process.execPath, [path.join(root, 'scripts', 'verify-orders-backup.mjs'), backup], {
      cwd: dir, encoding: 'utf8', timeout: 90000, stdio: 'pipe',
    }), /Invalid order JSON/, 'restore-drill пропустил битый payload заказа');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('monitor повторяет алерты, не теряет состояние и проверяет свежесть backup', () => {
  const script = read('monitor.sh');
  const alerts = read('alerts.sh');
  assert.match(script, /MONITOR_URL/);
  assert.match(script, /send_telegram "\$message"/);
  assert.match(script, /STATE_EXISTS/);
  assert.match(script, /elapsed >= interval/);
  assert.match(script, /DOWN_ALERT_INTERVAL_MINUTES/);
  assert.match(script, /BACKUP_MAX_AGE_HOURS/);
  assert.match(script, /orders-\*\.sqlite/);
  assert.match(script, /Наш Хамон: сайт снова отвечает OK/);
  assert.match(script, /Наш Хамон: сайт не отвечает OK/);
  assert.match(alerts, /api\.telegram\.org\/bot/);
  assert.match(alerts, /--config -/, 'URL с Telegram-токеном должен приходить через stdin curl');
  assert.doesNotMatch(alerts, /curl[^\n]*bot\$\{TELEGRAM_BOT_TOKEN\}/, 'Telegram-токен светится в argv процесса');
  assert.match(alerts, /"ok"\[\[:space:\]\]\*:\[\[:space:\]\]\*true/);
  assert.doesNotMatch(alerts, /\|\| true/);
});

test('systemd timers и OnFailure доставляют alerts о backup, health и сбоях сервисов', () => {
  assert.match(read('nash-hamon-backup.timer'), /OnCalendar=\*-\*-\* 03:30:00/);
  assert.match(read('nash-hamon-monitor.timer'), /OnUnitActiveSec=5min/);
  assert.match(read('nash-hamon-backup.service'), /ExecStart=\/opt\/nash-hamon\/backup\.sh/);
  assert.match(read('nash-hamon-backup.service'), /TimeoutStartSec=15min/);
  assert.match(read('nash-hamon-backup.service'), /OnFailure=nash-hamon-alert@nash-hamon-backup\.service/);
  assert.match(read('nash-hamon-monitor.service'), /ExecStart=\/opt\/nash-hamon\/monitor\.sh/);
  assert.match(read('nash-hamon-monitor.service'), /OnFailure=nash-hamon-alert@nash-hamon-monitor\.service/);
  assert.match(read('nash-hamon-alert@.service'), /ExecStart=\/opt\/nash-hamon\/alert-failure\.sh %i\.service/);
});

test('provision создаёт deploy-пользователя и не меняет права системного каталога systemd', () => {
  const script = read('provision-vps.sh');
  assert.match(script, /useradd --create-home --shell \/bin\/bash "\$DEPLOY_USER"/);
  assert.match(script, /usermod -aG docker "\$DEPLOY_USER"/);
  assert.match(script, /apt-get install -y .*util-linux/);
  assert.match(script, /install -d -m 700 "\$ROOT" \/var\/backups\/nash-hamon/);
  assert.match(script, /mkdir -p \/etc\/systemd\/system/);
  assert.doesNotMatch(script, /install -d -m 700[^\n]*\/etc\/systemd\/system/);
});

test('provision пишет DOMAIN/CADDY_EMAIL в .env идемпотентно, не затирая реальные значения', () => {
  const provision = read('provision-vps.sh');
  assert.match(provision, /source "\$\(dirname "\$0"\)\/env-file\.sh"/);
  assert.match(provision, /set_env_value "\$ROOT\/\.env" DOMAIN "\$DOMAIN"/);
  assert.match(provision, /set_env_value "\$ROOT\/\.env" CADDY_EMAIL "\$CADDY_EMAIL"/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'env-file-'));
  fs.copyFileSync(path.join(deploy, 'env-file.sh'), path.join(tmp, 'env-file.sh'));
  const run = (name, domain, email) => {
    execFileSync('bash', [
      '-c',
      'source ./env-file.sh; set_env_value "$1" DOMAIN "$2"; set_env_value "$1" CADDY_EMAIL "$3"',
      '_', name, domain, email,
    ], { cwd: tmp, stdio: 'pipe' });
  };
  try {
    const fresh = 'fresh.env';
    run(fresh, 'shop.example.ru', 'ops@example.ru');
    assert.match(fs.readFileSync(path.join(tmp, fresh), 'utf8'), /^DOMAIN=shop\.example\.ru$/m);
    assert.match(fs.readFileSync(path.join(tmp, fresh), 'utf8'), /^CADDY_EMAIL=ops@example\.ru$/m);
    assert.equal(fs.statSync(path.join(tmp, fresh)).mode & 0o777, 0o600);

    const existing = 'existing.env';
    fs.writeFileSync(path.join(tmp, existing), 'SHOP_MODE=live\nDOMAIN=\nCADDY_EMAIL=admin@example.ru\n');
    run(existing, 'shop.example.ru', 'ops@example.ru');
    assert.match(fs.readFileSync(path.join(tmp, existing), 'utf8'), /^DOMAIN=shop\.example\.ru$/m,
      'пустой DOMAIN из шаблона не заполнился');
    assert.match(fs.readFileSync(path.join(tmp, existing), 'utf8'), /^CADDY_EMAIL=ops@example\.ru$/m,
      'placeholder CADDY_EMAIL не заменился');

    const real = 'real.env';
    fs.writeFileSync(path.join(tmp, real), 'DOMAIN=shop.real.ru\nCADDY_EMAIL=owner@real.ru\n');
    run(real, 'other.example.ru', 'other@example.ru');
    assert.match(fs.readFileSync(path.join(tmp, real), 'utf8'), /^DOMAIN=shop\.real\.ru$/m,
      'provision затёр уже заполненный DOMAIN');
    assert.match(fs.readFileSync(path.join(tmp, real), 'utf8'), /^CADDY_EMAIL=owner@real\.ru$/m,
      'provision затёр уже заполненный CADDY_EMAIL');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('оба env-примера объявляют DOMAIN и CADDY_EMAIL', () => {
  for (const file of [path.join(repo, 'shop', '.env.example'), path.join(deploy, '.env.example')]) {
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /^DOMAIN=\S+$/m, `${file}: нет DOMAIN`);
    assert.match(text, /^CADDY_EMAIL=\S+$/m, `${file}: нет CADDY_EMAIL`);
  }
});

test('Compose передаёт .env приложению, а TRUST_PROXY_HEADERS и sandbox закреплены в production', () => {
  const compose = read('docker-compose.yml');
  assert.match(compose, /env_file:\s*\n\s*- \.env/, 'app больше не получает .env');
  const workflow = fs.readFileSync(path.join(repo, '.github', 'workflows', 'deploy.yml'), 'utf8');
  assert.match(workflow, /TRUST_PROXY_HEADERS=1 is required behind Caddy/);
  assert.match(workflow, /TBANK_SANDBOX=1 is forbidden in production/);
  assert.match(workflow, /TBANK_BASE_URL must not point to the T-Bank sandbox in production/);
  assert.match(read('.env.example'), /^TRUST_PROXY_HEADERS=1$/m);
});

test('shell-скрипты деплоя синтаксически корректны', () => {
  for (const name of ['deploy.sh', 'backup.sh', 'monitor.sh', 'provision-vps.sh', 'restore-test.sh', 'alerts.sh', 'alert-failure.sh']) {
    execFileSync('bash', ['-n', path.join(deploy, name)]);
  }
});

test('env-примеры не содержат боевых секретов и используют явные placeholders', () => {
  for (const name of ['.env.example', 'backup.env.example', 'monitor.env.example']) {
    const text = read(name);
    assert.doesNotMatch(text, /(?:TBANK_PASSWORD|ADMIN_PASSWORD|TELEGRAM_BOT_TOKEN|ONEC_TOKEN)=\S+/);
    assert.doesNotMatch(text, /ghp_[A-Za-z0-9]{20,}/);
  }
  assert.match(read('.env.example'), /SHOP_MODE=live/);
  assert.match(read('.env.example'), /TRUST_PROXY_HEADERS=1/);
  assert.match(read('backup.env.example'), /BACKUP_DIR=\/var\/backups\/nash-hamon/);
  assert.match(read('backup.env.example'), /RCLONE_CONFIG=\/root\/\.config\/rclone\/rclone\.conf/);
  assert.match(read('backup.env.example'), /RCLONE_REMOTE_RETENTION_DAYS=90/);
  assert.match(read('monitor.env.example'), /BACKUP_MAX_AGE_HOURS=30/);
  const ignored = execFileSync('git', ['check-ignore', '--no-index', 'deploy/.env', 'deploy/backup.env', 'deploy/monitor.env', 'deploy/current-image'], { cwd: repo, encoding: 'utf8' }).trim().split(/\r?\n/);
  assert.equal(ignored.length, 4);
});
