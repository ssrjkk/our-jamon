const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sqlite = require('node:sqlite');
const { execFileSync } = require('node:child_process');
const { createSystem, root } = require('./helpers.cjs');

const ADMIN_PASSWORD = 'test-only-admin-passphrase';
const BANK_PASSWORD = 'test-only-bank-passphrase';
const LIVE_ENV = {
  SHOP_MODE: 'live',
  SHOP_URL: 'https://shop.example.test',
  TBANK_TERMINAL_KEY: 'test-terminal',
  TBANK_PASSWORD: BANK_PASSWORD,
  TBANK_TAXATION: 'usn_income',
  TBANK_VAT: 'vat22',
};

function withSystem(action, options) {
  const system = createSystem(options);
  return action(system).finally(() => system.cleanup());
}

function orderFields(overrides = {}) {
  const now = new Date().toISOString();
  return {
    id: 'NH-AUDIT-1',
    accessToken: crypto.randomBytes(16).toString('hex'),
    createdAt: now,
    consentedAt: now,
    demo: false,
    customer: { name: 'Test customer', phone: '+79991234567' },
    delivery: { id: 'pickup', name: 'Самовывоз', cost: 0, baseCost: 0, freeFrom: null },
    messenger: 'SMS',
    items: [{ uid: 'item-1', productId: 'nf-00000229', title: 'Test product', label: '300 г', price: 450, weightG: 300, pricePerKg: null, requiresWeightCheck: false, weightConfirmed: true, pieceId1c: null, qty: 1 }],
    itemsSum: 450,
    total: 450,
    status: 'paid',
    paymentMethod: 'card',
    paymentId: 'PAY-1',
    paidPaymentId: 'PAY-1',
    paymentIds: ['PAY-1'],
    paymentUrl: 'https://payment.example.test/session',
    ...overrides,
  };
}

async function login(s) {
  process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;
  const response = await s.load('app/api/admin/login/route.ts').POST(s.request({ password: ADMIN_PASSWORD }));
  assert.equal(response.status, 200);
  s.applyCookies(response);
}

function patch(s, id, body) {
  return s.load('app/api/orders/[id]/route.ts').PATCH(s.request(body, `${process.env.SHOP_URL}/api/orders/${id}`), s.context(id));
}

function notification(s, order, status, paymentId, success = true) {
  const tbank = s.load('lib/tbank.ts');
  const body = { TerminalKey: 'test-terminal', OrderId: order.id, PaymentId: paymentId, Amount: order.total * 100, Success: success, Status: status };
  body.Token = tbank.tbankToken(body, BANK_PASSWORD);
  return s.load('app/api/tbank/notify/route.ts').POST(s.request(body));
}

test('checkout idempotency returns one order and one consent row', () => withSystem(async (s) => {
  const items = [{ productId: 'nf-00000229', kind: 'pack', qty: 1 }];
  const quote = await s.load('lib/checkout.ts').quoteCart(items, 'pickup');
  const idempotencyKey = crypto.randomUUID();
  const payload = { customer: { name: 'Test', phone: '+79991234567' }, consent: true, items, deliveryId: 'pickup', messenger: 'SMS', idempotencyKey, expectedItemsSum: quote.itemsSum, expectedDeliveryCost: quote.delivery.cost };
  const route = s.load('app/api/orders/route.ts');
  const [first, second] = await Promise.all([route.POST(s.request(payload)), route.POST(s.request(payload))]);
  assert.deepEqual([first.status, second.status], [201, 200]);
  assert.equal(first.body.orderId, second.body.orderId);
  assert.equal(second.body.replayed, true);
  assert.equal(first.body.accessToken, undefined);
  const changed = await route.POST(s.request({ ...payload, customer: { name: 'Test', phone: '+79991234568' } }));
  assert.equal(changed.status, 409);
  assert.equal((await s.load('lib/orders.ts').readOrders()).length, 1);
  const db = new sqlite.DatabaseSync(process.env.ORDERS_DB_PATH);
  try {
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS count FROM consent_log').get()).count), 1);
  } finally { db.close(); }
}));

test('checkout fingerprint не зависит от locale и порядка коллизирующих ключей', () => withSystem(async (s) => {
  const { checkoutFingerprint } = s.load('lib/idempotency.ts');
  const composed = 'é';
  const decomposed = 'e\u0301';
  assert.equal(composed.localeCompare(decomposed), 0, 'мутационный кейс потерял коллизию в текущем locale');
  const left = { [composed]: 1, [decomposed]: 2, nested: { b: 2, a: 1 } };
  const right = { nested: { a: 1, b: 2 }, [decomposed]: 2, [composed]: 1 };
  assert.equal(checkoutFingerprint(left), checkoutFingerprint(right), 'одинаковый payload получил разные idempotency-key');
}));

test('late confirmed payment is saved when its piece was reassigned', () => withSystem(async (s) => {
  const orders = s.load('lib/orders.ts');
  const old = orderFields({ status: 'awaiting_payment', paidPaymentId: undefined, items: [{ uid: 'piece', productId: 'nf-00000213', title: 'Test cut', label: '300 г', price: 450, weightG: 300, pricePerKg: 1500, requiresWeightCheck: true, weightConfirmed: true, pieceId1c: 'PIECE-LATE', qty: 1 }] });
  await orders.saveOrder(old);
  const db = new sqlite.DatabaseSync(process.env.ORDERS_DB_PATH);
  db.prepare('UPDATE reservations SET reserved_at = ? WHERE order_id = ?').run(new Date(Date.now() - 2 * 3600000).toISOString(), old.id);
  db.close();
  const second = { ...old, id: 'NH-AUDIT-SECOND' };
  await orders.saveOrder(second);
  const response = await notification(s, old, 'CONFIRMED', 'PAY-1');
  assert.equal(response.status, 200);
  const saved = await orders.getOrder(old.id);
  assert.equal(saved.status, 'paid');
  assert.equal(saved.reservationConflict, true);
  assert.equal((await orders.getOrder(second.id)).status, 'awaiting_payment');
}, { env: { ...LIVE_ENV, RESERVATION_TTL_HOURS: '1' } }));

test('terminal webhook conflict is reconciled through GetState', () => withSystem(async (s) => {
  const orders = s.load('lib/orders.ts');
  const order = orderFields({ status: 'awaiting_payment', paidPaymentId: undefined, paymentStates: { 'PAY-1': 'pending' } });
  await orders.saveOrder(order);
  await notification(s, order, 'CANCELED', 'PAY-1');
  global.fetch = async () => ({ ok: true, json: async () => ({ Success: true, Status: 'CANCELED' }) });
  assert.equal((await notification(s, order, 'CONFIRMED', 'PAY-1')).status, 200);
  assert.equal((await orders.getOrder(order.id)).status, 'awaiting_payment');
  global.fetch = async () => ({ ok: true, json: async () => ({ Success: true, Status: 'CONFIRMED' }) });
  assert.equal((await notification(s, order, 'CONFIRMED', 'PAY-1')).status, 200);
  assert.equal((await orders.getOrder(order.id)).status, 'paid');
}, { env: LIVE_ENV }));

test('legacy duplicate ID preserves the existing customer', () => {
  const dir = fs.mkdtempSync(path.join(root, 'test-results', 'legacy-regression-'));
  const dbPath = path.join(dir, 'orders.sqlite');
  const existing = orderFields();
  const db = new sqlite.DatabaseSync(dbPath);
  db.exec('CREATE TABLE orders (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)))');
  db.prepare('INSERT INTO orders (id, created_at, payload) VALUES (?, ?, ?)').run(existing.id, existing.createdAt, JSON.stringify(existing));
  db.close();
  const system = createSystem({ dbPath, legacy: [{ ...existing, customer: { name: 'Legacy', phone: '+79991111111' }, items: [{ productId: 'missing-product', label: 'На развес', price: 450, weightG: 300, requiresWeightCheck: true, qty: 1 }] }] });
  return (async () => {
    try {
      const saved = await system.load('lib/orders.ts').getOrder(existing.id);
      assert.deepEqual(saved.customer, existing.customer);
    } finally { system.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
  })();
});

test('rate limit reserves before await and releases only successful login', () => withSystem(async (s) => {
  const { throttle } = s.load('lib/rate-limit.ts');
  const first = throttle('audit', 'ip-1', 1, 60000, 1000, true);
  assert.equal(first.allowed, true);
  assert.equal(throttle('audit', 'ip-1', 1, 60000, 1001, true).allowed, false);
  first.release();
  assert.equal(throttle('audit', 'ip-1', 1, 60000, 1002, true).allowed, true);
}));

test('proxy headers are ignored unless explicitly trusted', () => withSystem(async (s) => {
  const { clientAddress } = s.load('lib/rate-limit.ts');
  process.env.TRUST_PROXY_HEADERS = '0';
  assert.equal(clientAddress(new Headers({ 'x-forwarded-for': '203.0.113.10' })), null);
  process.env.TRUST_PROXY_HEADERS = '1';
  assert.equal(clientAddress(new Headers({ 'x-forwarded-for': '203.0.113.10' })), '203.0.113.10');
}));

test('admin logout revokes the server-side session', () => withSystem(async (s) => {
  process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;
  const admin = s.load('lib/admin.ts');
  const token = admin.adminToken();
  s.jar.set(admin.ADMIN_COOKIE, token);
  assert.equal(await admin.isAdmin(), true);
  const response = await s.load('app/api/admin/login/route.ts').DELETE(s.request(null, 'http://localhost:3302/api/admin/login'));
  assert.equal(response.status, 200);
  assert.equal(await admin.isAdmin(), false);
}));

test('expired order token no longer authorizes buyer access', () => withSystem(async (s) => {
  const order = orderFields({ accessTokenExpiresAt: new Date(Date.now() - 1000).toISOString() });
  await s.load('lib/orders.ts').saveOrder(order);
  assert.equal(await s.load('lib/order-access.ts').getAuthorizedOrder(order.id, order.accessToken), undefined);
}));

test('1C rejects plain HTTP before sending PII', () => withSystem(async (s) => {
  process.env.ONEC_API_URL = 'http://catalog.example.test';
  const result = await s.load('lib/onec.ts').pushOrderToOneC(orderFields());
  assert.deepEqual(result, { ok: false, error: 'one_c_invalid_url' });
}, { env: { SHOP_MODE: 'live' } }));

test('multipart webhook form is parsed without bypassing the body limit', () => withSystem(async (s) => {
  const form = new FormData();
  form.set('OrderId', 'NH-1');
  form.set('PaymentId', '123');
  const request = new Request('https://shop.example.test/api/tbank/notify', { method: 'POST', body: form });
  const parsed = await s.load('lib/request-body.ts').readFormRequest(request);
  assert.equal(parsed.OrderId, 'NH-1');
  assert.equal(parsed.PaymentId, '123');
}));

test('oversized public request body returns 413', () => withSystem(async (s) => {
  const response = await s.load('app/api/cart/route.ts').POST(s.request({ items: [], deliveryId: 'pickup', padding: 'x'.repeat(70 * 1024) }));
  assert.equal(response.status, 413);
}));

test('consent insert failure rolls back the order', () => withSystem(async (s) => {
  const orders = s.load('lib/orders.ts');
  await orders.getOrder('missing');
  const db = new sqlite.DatabaseSync(process.env.ORDERS_DB_PATH);
  db.exec("CREATE TRIGGER fail_consent BEFORE INSERT ON consent_log BEGIN SELECT RAISE(ABORT, 'consent failed'); END");
  db.close();
  const items = [{ productId: 'nf-00000229', kind: 'pack', qty: 1 }];
  const quote = await s.load('lib/checkout.ts').quoteCart(items, 'pickup');
  const payload = { customer: { name: 'Test', phone: '+79991234567' }, consent: true, items, deliveryId: 'pickup', messenger: 'SMS', idempotencyKey: crypto.randomUUID(), expectedItemsSum: quote.itemsSum, expectedDeliveryCost: quote.delivery.cost };
  const response = await s.load('app/api/orders/route.ts').POST(s.request(payload));
  assert.equal(response.status, 503);
  assert.equal((await orders.readOrders()).length, 0);
}));

test('retention сохраняет PII оплаченного заказа до выполнения и закрывает просроченные unpaid', () => withSystem(async (s) => {
  const orders = s.load('lib/orders.ts');
  const old = new Date(Date.now() - 30 * 86400000).toISOString();
  const paid = orderFields({ id: 'NH-PII-PAID', createdAt: old });
  await orders.saveOrder(paid);
  await orders.mutateOrder(paid.id, () => {});
  const kept = await orders.getOrder(paid.id);
  assert.equal(kept.customer.name, 'Test customer', 'оплаченный невыполненный заказ потерял PII до выдачи');
  assert.equal(kept.customer.phone, '+79991234567');
  assert.equal(kept.piiAnonymizedAt, undefined);

  const fulfilled = orderFields({ id: 'NH-PII-DONE', status: 'fulfilled', createdAt: old });
  await orders.saveOrder(fulfilled);
  await orders.mutateOrder(fulfilled.id, () => {});
  const done = await orders.getOrder(fulfilled.id);
  assert.equal(done.customer.name, '[удалено]');
  assert.equal(done.customer.phone, '[удалено]');
  assert.ok(done.piiAnonymizedAt);

  const unpaid = orderFields({ id: 'NH-PII-UNPAID', status: 'awaiting_payment', createdAt: old, paidPaymentId: undefined, paymentIds: undefined, paymentId: undefined, paymentUrl: undefined });
  await orders.saveOrder(unpaid);
  await orders.mutateOrder(unpaid.id, () => {});
  const closed = await orders.getOrder(unpaid.id);
  assert.equal(closed.status, 'cancelled', 'просроченный неоплаченный заказ остался висеть');
  assert.equal(closed.customer.name, '[удалено]');
  assert.equal(closed.customer.phone, '[удалено]');
}, { env: { PII_RETENTION_DAYS: '1' } }));

// Чистка идёт лениво: между «срок вышел» и «запись реально стёрта» проходит столько
// дней, сколько в магазин не заходили. Метка должна показывать второй момент, иначе
// отчёт о хранении персональных данных рисует дату, которой ничего не происходило.
test('retention фиксирует момент стирания, а не дату отсечки', () => withSystem(async (s) => {
  const stale = orderFields({ status: 'fulfilled', createdAt: new Date(Date.now() - 30 * 86400000).toISOString() });
  const orders = s.load('lib/orders.ts');
  await orders.saveOrder(stale);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await orders.mutateOrder(stale.id, () => {});
  const saved = await orders.getOrder(stale.id);
  assert.equal(saved.customer.name, '[удалено]');
  const stamp = Date.parse(saved.piiAnonymizedAt);
  assert.ok(Number.isFinite(stamp), 'момент стирания не записан');
  assert.ok(Math.abs(stamp - Date.now()) < 60000, `метка ${saved.piiAnonymizedAt} отстоит от текущего момента: записана дата отсечки`);
}, { env: { PII_RETENTION_DAYS: '1' } }));

test('bank return ticket is one-time and sets the order cookie', () => withSystem(async (s) => {
  const ticket = 'a'.repeat(48);
  const hash = crypto.createHash('sha256').update(ticket).digest('hex');
  const order = orderFields({ id: 'NH-AAAAAAAAAAAA', status: 'awaiting_payment', paidPaymentId: undefined, returnTicketHash: hash, returnTicketExpiresAt: new Date(Date.now() + 60000).toISOString() });
  await s.load('lib/orders.ts').saveOrder(order);
  const route = s.load('app/api/order-return/route.ts');
  const request = s.request(null, `http://127.0.0.1:3000/api/order-return?id=${order.id}&ticket=${ticket}`);
  const first = await route.GET(request);
  assert.equal(first.status, 303);
  assert.equal(first.headers.get('location'), `${process.env.SHOP_URL}/order/${order.id}`);
  assert.equal(first.cookieChanges.size, 1);
  assert.equal((await s.load('lib/orders.ts').getOrder(order.id)).returnTicketHash, undefined);
  assert.equal((await route.GET(request)).status, 404);
}));

test('closing receipt reuses request key and does not resend after external ID', () => withSystem(async (s) => {
  const order = orderFields();
  await s.load('lib/orders.ts').saveOrder(order);
  await login(s);
  const calls = [];
  global.fetch = async (_url, options) => {
    calls.push(options.headers);
    return { ok: true, json: async () => ({ Success: true, ReceiptId: 'RECEIPT-1' }) };
  };
  assert.equal((await patch(s, order.id, { action: 'closing-receipt' })).status, 200);
  assert.equal((await patch(s, order.id, { action: 'closing-receipt' })).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]['Idempotency-Key'], (await s.load('lib/orders.ts').getOrder(order.id)).closingReceiptRequestId);
  assert.equal((await s.load('lib/orders.ts').getOrder(order.id)).closingReceiptExternalId, 'RECEIPT-1');
}, { env: LIVE_ENV }));

test('payment review flag blocks new Init until explicit confirmation', () => withSystem(async (s) => {
  const order = orderFields({ status: 'awaiting_payment', paidPaymentId: undefined, paymentId: undefined, paymentIds: ['PAY-OLD'], paymentStates: { 'PAY-OLD': 'cancelled' }, paymentUrl: undefined, paymentReviewRequired: true, paymentReviewReason: 'conflicting_confirmed_after_cancelled' });
  await s.load('lib/orders.ts').saveOrder(order);
  const tbank = s.load('lib/tbank.ts');
  let calls = 0;
  tbank.createTbankPayment = async () => { calls += 1; return { ok: true, paymentId: 'PAY-NEW', paymentUrl: 'https://payment.example.test/new' }; };
  const checkout = s.load('lib/checkout.ts');
  await checkout.initializeOrderPayment(order.id, process.env.SHOP_URL);
  assert.equal(calls, 0);
  const updated = await checkout.initializeOrderPayment(order.id, process.env.SHOP_URL, true);
  assert.equal(calls, 1);
  assert.equal(updated.paymentId, 'PAY-NEW');
  assert.equal(updated.paymentReviewRequired, undefined);
}, { env: LIVE_ENV }));

test('parallel Init reconciliation creates only one replacement payment', () => withSystem(async (s) => {
  const order = orderFields({ status: 'awaiting_payment', paidPaymentId: undefined, paymentId: undefined, paymentIds: ['PAY-1'], paymentStates: { 'PAY-1': 'pending' }, paymentUrl: undefined });
  await s.load('lib/orders.ts').saveOrder(order);
  const tbank = s.load('lib/tbank.ts');
  let createCalls = 0;
  tbank.createTbankPayment = async () => {
    createCalls += 1;
    return { ok: true, paymentId: `PAY-NEW-${createCalls}`, paymentUrl: `https://payment.example.test/${createCalls}` };
  };
  let release;
  let startedResolve;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  tbank.fetchTbankPaymentState = async () => {
    startedResolve();
    await new Promise((resolve) => { release = resolve; });
    return { ok: true, status: 'CANCELED' };
  };
  const checkout = s.load('lib/checkout.ts');
  const first = checkout.initializeOrderPayment(order.id, process.env.SHOP_URL);
  await started;
  const second = checkout.initializeOrderPayment(order.id, process.env.SHOP_URL);
  release();
  const results = await Promise.allSettled([first, second]);
  assert.equal(createCalls, 1);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const saved = await s.load('lib/orders.ts').getOrder(order.id);
  assert.deepEqual(saved.paymentIds, ['PAY-1', 'PAY-NEW-1']);
  assert.equal(saved.paymentId, 'PAY-NEW-1');
}, { env: LIVE_ENV }));

test('uncertain Init blocks blind retry until explicit confirmation', () => withSystem(async (s) => {
  const order = orderFields({ status: 'awaiting_payment', paidPaymentId: undefined, paymentId: undefined, paymentIds: undefined, paymentUrl: undefined });
  await s.load('lib/orders.ts').saveOrder(order);
  const tbank = s.load('lib/tbank.ts');
  let calls = 0;
  tbank.createTbankPayment = async () => {
    calls += 1;
    return calls === 1 ? { ok: false, error: 'payment_unavailable', uncertain: true } : { ok: true, paymentId: 'PAY-2', paymentUrl: 'https://payment.example.test/2' };
  };
  const checkout = s.load('lib/checkout.ts');
  await checkout.initializeOrderPayment(order.id, process.env.SHOP_URL);
  await checkout.initializeOrderPayment(order.id, process.env.SHOP_URL);
  assert.equal(calls, 1);
  const updated = await checkout.initializeOrderPayment(order.id, process.env.SHOP_URL, true);
  assert.equal(calls, 2);
  assert.equal(updated.paymentId, 'PAY-2');
}, { env: LIVE_ENV }));

test('active Init is reconciled before another payment is created', () => withSystem(async (s) => {
  const order = orderFields({ status: 'awaiting_payment', paidPaymentId: undefined, paymentId: undefined, paymentIds: undefined, paymentUrl: undefined });
  await s.load('lib/orders.ts').saveOrder(order);
  const tbank = s.load('lib/tbank.ts');
  let calls = 0;
  tbank.createTbankPayment = async () => {
    calls += 1;
    return calls === 1 ? { ok: false, paymentId: 'PAY-1', uncertain: true } : { ok: true, paymentId: 'PAY-2', paymentUrl: 'https://payment.example.test/2' };
  };
  tbank.fetchTbankPaymentState = async () => ({ ok: true, status: 'CANCELED' });
  const checkout = s.load('lib/checkout.ts');
  await checkout.initializeOrderPayment(order.id, process.env.SHOP_URL);
  const updated = await checkout.initializeOrderPayment(order.id, process.env.SHOP_URL);
  assert.equal(calls, 2);
  assert.equal(updated.paymentId, 'PAY-2');
  assert.deepEqual(updated.paymentIds, ['PAY-1', 'PAY-2']);
}, { env: LIVE_ENV }));

test('health canary writes to the main database, not a TEMP table', () => {
  const source = fs.readFileSync(path.join(root, 'lib', 'orders.ts'), 'utf8');
  assert.match(source, /CREATE TABLE IF NOT EXISTS health_write_canary/);
  assert.doesNotMatch(source, /CREATE TEMP TABLE health_write_canary/);
});

test('SQLite backup script creates a restorable copy', () => {
  const dir = fs.mkdtempSync(path.join(root, 'test-results', 'backup-regression-'));
  const source = path.join(dir, 'orders.sqlite');
  const output = path.join(dir, 'backup.sqlite');
  const db = new sqlite.DatabaseSync(source);
  db.exec('CREATE TABLE orders (id TEXT PRIMARY KEY, payload TEXT)');
  db.prepare('INSERT INTO orders VALUES (?, ?)').run('NH-1', '{}');
  db.close();
  try {
    execFileSync(process.execPath, [path.join(root, 'scripts', 'backup-orders.mjs'), output], { env: { ...process.env, ORDERS_DB_PATH: source }, stdio: 'pipe' });
    const copy = new sqlite.DatabaseSync(output, { readOnly: true });
    try { assert.equal((copy.prepare('SELECT id FROM orders').get()).id, 'NH-1'); } finally { copy.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Pages workflow publishes only own successful main pushes', () => {
  const workflow = fs.readFileSync(path.join(root, '..', '.github', 'workflows', 'pages.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(workflow, /workflow_run:/);
  assert.match(workflow, /workflows:\s*\["CI"\]/);
  assert.match(workflow, /checks: read/, 'Pages не может проверить CodeQL без checks:read');
  assert.doesNotMatch(workflow, /workflow_dispatch:/);
  const lines = workflow.split('\n');
  for (const job of ['demo', 'deploy']) {
    const start = lines.findIndex((line) => line === `  ${job}:`);
    assert.notEqual(start, -1, `Pages job is missing: ${job}`);
    let end = lines.findIndex((line, index) => index > start && /^  \S/.test(line));
    if (end === -1) end = lines.length;
    const source = lines.slice(start, end).join('\n');
    assert.match(source, /conclusion == 'success'/, `${job} is not gated on green CI`);
    assert.match(source, /workflow_run\.event == 'push'/, `${job} accepts a pull_request workflow_run`);
    assert.match(source, /workflow_run\.head_repository\.full_name == github\.repository/, `${job} accepts a fork head`);
    assert.match(source, /workflow_run\.head_branch == 'main'/, `${job} accepts a non-main head`);
    if (job === 'demo') {
      assert.match(source, /Require green CodeQL/, 'Pages публикует артефакт до результата CodeQL');
      assert.match(source, /for check in 'Analyze \(actions\)' 'Analyze \(javascript-typescript\)'/, 'Pages ждёт не оба языка CodeQL');
      assert.match(source, /HEAD_SHA: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/, 'Pages не фиксирует HEAD_SHA CodeQL');
      assert.match(source, /commits\/\$\{HEAD_SHA\}\/check-runs/, 'Pages проверяет CodeQL не того коммита');
    }
  }
});

test('Pages artifact refuses a foreign directory even with a partial manifest', () => {
  const dir = fs.mkdtempSync(path.join(root, 'test-results', 'pages-unsafe-'));
  fs.writeFileSync(path.join(dir, '__pages-artifact.json'), JSON.stringify({ partial: true, files: [] }));
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep');
  try {
    assert.throws(() => execFileSync(process.execPath, [path.join(root, 'scripts', 'build-pages-artifact.mjs')], { env: { ...process.env, PAGES_ARTIFACT_DIR: dir }, stdio: 'pipe' }));
    assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'keep');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
