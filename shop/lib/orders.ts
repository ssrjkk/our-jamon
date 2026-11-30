import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AdminAuditEntry, CartItemInput, CartItemResolved, Order, OrderStatus, Product } from './types';
import { PRODUCTS, averageWeightOf, piecePriceOf } from './products';
import { MAX_CART_LINES, MAX_QTY_PER_LINE, MIN_QTY_PER_LINE } from './cart';
import { logServerError } from './server-log';
import { weightPriceOf, CUT_WEIGHT_MIN_G, CUT_WEIGHT_MAX_G, CUT_RANGE } from './price';

export class OrderConflict extends Error {}

export interface OrderMutationOptions {
  allowReservationConflict?: boolean;
  audit?: { action: string; ip: string | null; detail?: string } | ((order: Order) => { action: string; ip: string | null; detail?: string } | undefined);
}

export interface SaveOrderOptions {
  idempotencyKey?: string;
  fingerprint?: string;
  consent?: { ip: string | null; version?: string };
}

// Бросок ссылки на оплату не должен навечно убирать кусок с витрины: резерв живёт
// RESERVATION_TTL_HOURS с последней записи заказа, поэтому согласование веса хозяином
// обнуляет часы, а забытый заказ освобождает кусок сам. Оплаченный заказ держит кусок:
// его резерв снимает только отмена. Просрочку выпускает не крон, а любое обращение к
// базе, потому что отдельного процесса в контейнере нет.
const RESERVATION_TTL_DEFAULT_HOURS = 24;
const UNPAID_RESERVATION_PIECE_CAP_DEFAULT = 10;
const ADMIN_AUDIT_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;
const ADMIN_AUDIT_MAX_ROWS = 10000;
const ORDER_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PII_RETENTION_DEFAULT_DAYS = 365;

function positiveDays(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const days = Number(raw);
  if (!Number.isSafeInteger(days) || days <= 0) throw new Error(`${name} must be a positive whole number of days`);
  return days;
}

function reservationTtlMs(): number {
  const raw = process.env.RESERVATION_TTL_HOURS?.trim();
  if (!raw) return RESERVATION_TTL_DEFAULT_HOURS * 3600000;
  const hours = Number(raw);
  if (!Number.isSafeInteger(hours) || hours <= 0) throw new Error('RESERVATION_TTL_HOURS must be a positive whole number of hours');
  return hours * 3600000;
}

function unpaidReservationPieceCap(): number {
  const raw = process.env.MAX_UNPAID_RESERVED_PIECES?.trim();
  if (!raw) return UNPAID_RESERVATION_PIECE_CAP_DEFAULT;
  const cap = Number(raw);
  if (!Number.isSafeInteger(cap) || cap <= 0) throw new Error('MAX_UNPAID_RESERVED_PIECES must be a positive whole number');
  return cap;
}

let database: DatabaseSync | undefined;

function persist(db: DatabaseSync, order: Order, allowReservationConflict = false): void {
  const write = db.prepare('INSERT INTO orders (id, created_at, payload) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload');
  write.run(order.id, order.createdAt, JSON.stringify(order));
  db.prepare('DELETE FROM reservations WHERE order_id = ?').run(order.id);
  if (order.status !== 'cancelled') {
    const reserve = db.prepare('INSERT OR IGNORE INTO reservations (piece_id, order_id, reserved_at) VALUES (?, ?, ?)');
    const reservedAt = new Date().toISOString();
    let conflict = false;
    for (const item of order.items) {
      if (!item.pieceId1c) continue;
      const result = reserve.run(item.pieceId1c, order.id, reservedAt);
      if (Number(result.changes) === 1) continue;
      if (!allowReservationConflict) throw new OrderConflict('Этот кусок уже зарезервирован. Выберите другой.');
      conflict = true;
    }
    if (conflict) {
      order.reservationConflict = true;
      write.run(order.id, order.createdAt, JSON.stringify(order));
    }
  }
}

function releaseExpiredReservations(db: DatabaseSync, now = Date.now()): void {
  db.prepare(`DELETE FROM reservations WHERE reserved_at <> '' AND reserved_at < ?
    AND order_id IN (SELECT id FROM orders WHERE json_extract(payload, '$.status') IN ('awaiting_confirmation', 'awaiting_payment'))`)
    .run(new Date(now - reservationTtlMs()).toISOString());
}

function purgeExpiredPii(db: DatabaseSync, now = Date.now()): void {
  const days = positiveDays('PII_RETENTION_DAYS', PII_RETENTION_DEFAULT_DAYS);
  const cutoff = new Date(now - days * 86400000).toISOString();
  // Метка — момент стирания, а не граница отсечки: чистка идёт лениво внутри любой
  // записи, и между «пора» и «фактически стёрто» может пройти сколько угодно дней.
  // Оплаченный заказ держит ПДн до выдачи/возврата: иначе лавка теряет контакты покупателя,
  // которому ещё должен передать хамон. Просроченные неоплаченные заказы сначала закрываем,
  // затем обезличиваем вместе с уже завершёнными.
  db.prepare(`UPDATE orders SET payload = json_set(payload,
    '$.status', CASE WHEN json_extract(payload, '$.status') IN ('awaiting_confirmation', 'awaiting_payment') THEN 'cancelled' ELSE json_extract(payload, '$.status') END,
    '$.customer.name', '[удалено]', '$.customer.phone', '[удалено]',
    '$.delivery.address', '[удалено]', '$.piiAnonymizedAt', ?)
    WHERE created_at < ? AND json_extract(payload, '$.piiAnonymizedAt') IS NULL
      AND json_extract(payload, '$.status') IN ('awaiting_confirmation', 'awaiting_payment', 'fulfilled', 'cancelled')`)
    .run(new Date(now).toISOString(), cutoff);
  db.prepare("UPDATE consent_log SET ip = 'deleted' WHERE ts < ? AND ip <> 'deleted'").run(cutoff);
  db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(cutoff);
}

function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    releaseExpiredReservations(db);
    purgeExpiredPii(db);
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    if (error instanceof Error && error.message.includes('reservations.piece_id')) {
      throw new OrderConflict('Этот кусок уже зарезервирован. Выберите другой.');
    }
    throw error;
  }
}

function migrateLegacy(db: DatabaseSync, filename: string): void {
  if (!fs.existsSync(/* turbopackIgnore: true */ filename)) return;
  const legacy: unknown = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ filename, 'utf8'));
  if (!Array.isArray(legacy)) throw new Error('Legacy order storage is not an array');
  const existing = new Set(db.prepare('SELECT id FROM orders').all().map((row) => String(row.id)));
  for (const value of legacy) {
    if (!value || typeof value !== 'object' || typeof value.id !== 'string') {
      throw new Error('Legacy order storage contains an invalid order');
    }
    if (existing.has(value.id)) continue;
    if (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))
      || !value.customer || typeof value.customer.name !== 'string' || !value.customer.name.trim()
      || typeof value.customer.phone !== 'string' || !value.customer.phone.trim()
      || !value.delivery || typeof value.delivery.id !== 'string' || typeof value.delivery.name !== 'string'
      || !(value.delivery.cost === null || Number.isSafeInteger(value.delivery.cost))
      || !Array.isArray(value.items) || !value.items.length
      || !Number.isSafeInteger(value.itemsSum) || !(value.total === null || Number.isSafeInteger(value.total))) {
      throw new Error('Legacy order storage contains an invalid order');
    }
    const status = value.status === 'awaiting_weight' ? 'awaiting_confirmation' : value.status;
    if (!['awaiting_confirmation', 'awaiting_payment', 'paid', 'fulfilled', 'cancelled'].includes(status)) {
      throw new Error('Legacy order storage contains an invalid status');
    }
    const order: Order = {
      ...value,
      status,
      accessToken: typeof value.accessToken === 'string' && /^[a-f0-9]{32}$/.test(value.accessToken) ? value.accessToken : newAccessToken(),
      consentedAt: value.consentedAt ?? null,
      demo: value.demo ?? /^(MOCK|DEMO|TEST)-/.test(value.paymentId || ''),
      delivery: { ...value.delivery, baseCost: value.delivery.baseCost ?? value.delivery.cost, freeFrom: value.delivery.freeFrom ?? null },
      items: value.items.map((item: CartItemResolved) => {
        if (!item || typeof item !== 'object' || typeof item.productId !== 'string' || typeof item.label !== 'string'
          || !Number.isSafeInteger(item.price) || item.price < 0 || !Number.isSafeInteger(item.weightG) || item.weightG < 0
          || !Number.isSafeInteger(item.qty) || item.qty < 1) {
          throw new Error('Legacy order storage contains an invalid item');
        }
        const product = PRODUCTS.find((candidate) => candidate.id === item.productId);
        const fixed = product?.pieces[0]?.price !== undefined;
        const rate = !item.requiresWeightCheck || fixed ? null
          : item.label.startsWith('На развес') ? product?.bulk?.pricePerKg : product?.pricePerKg;
        if (item.requiresWeightCheck && !fixed && typeof item.pricePerKg !== 'number' && typeof rate !== 'number') {
          throw new Error('Legacy weight price cannot be restored');
        }
        return { ...item, pricePerKg: item.pricePerKg === undefined ? rate ?? null : item.pricePerKg, weightConfirmed: item.weightConfirmed ?? (!item.requiresWeightCheck || status === 'awaiting_payment' || status === 'paid' || status === 'fulfilled') };
      }),
    };
    if (existing.has(order.id)) continue;
    persist(db, order);
    existing.add(order.id);
  }
}

function getDatabase(): DatabaseSync {
  if (database) return database;
  // Persistent order data must never be traced into the server bundle.
  const filename = path.resolve(/* turbopackIgnore: true */ process.env.ORDERS_DB_PATH || path.join(process.cwd(), 'data/orders.sqlite'));
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec('CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))); CREATE TABLE IF NOT EXISTS reservations (piece_id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, reserved_at TEXT NOT NULL DEFAULT \'\'); CREATE INDEX IF NOT EXISTS orders_created_at ON orders(created_at DESC); CREATE TABLE IF NOT EXISTS admin_audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, action TEXT NOT NULL, order_id TEXT, detail TEXT, ip TEXT NOT NULL); CREATE INDEX IF NOT EXISTS admin_audit_ts ON admin_audit_log(id DESC); CREATE TABLE IF NOT EXISTS consent_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, order_id TEXT NOT NULL, consent_version TEXT NOT NULL, ip TEXT NOT NULL); CREATE TABLE IF NOT EXISTS order_idempotency (key TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE, created_at TEXT NOT NULL, fingerprint TEXT); CREATE INDEX IF NOT EXISTS order_idempotency_created ON order_idempotency(created_at); CREATE TABLE IF NOT EXISTS admin_sessions (jti TEXT PRIMARY KEY, expires_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS admin_sessions_expires ON admin_sessions(expires_at); CREATE TABLE IF NOT EXISTS admin_totp_state (id INTEGER PRIMARY KEY CHECK (id = 1), last_used_step INTEGER NOT NULL DEFAULT 0); INSERT OR IGNORE INTO admin_totp_state (id, last_used_step) VALUES (1, 0);');
    // База, поднятая до срока резерва, колонки не имеет: без штампа просрочку считать
    // нечем, поэтому старые строки получают время появления заказа и доживают свой срок.
    const columns = db.prepare('PRAGMA table_info(reservations)').all().map((row) => String(row.name));
    if (!columns.includes('reserved_at')) {
      db.exec('ALTER TABLE reservations ADD COLUMN reserved_at TEXT NOT NULL DEFAULT \'\'');
      db.exec('UPDATE reservations SET reserved_at = (SELECT created_at FROM orders WHERE orders.id = reservations.order_id) WHERE reserved_at = \'\'');
    }
    const idempotencyColumns = db.prepare('PRAGMA table_info(order_idempotency)').all().map((row) => String(row.name));
    if (!idempotencyColumns.includes('fingerprint')) db.exec('ALTER TABLE order_idempotency ADD COLUMN fingerprint TEXT');
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version.user_version === 0) {
      // The JSON source stays untouched; the schema version prevents a second import.
      transaction(db, () => {
        const current = db.prepare('PRAGMA user_version').get() as { user_version: number };
        if (current.user_version === 0) {
          migrateLegacy(db, process.env.ORDERS_LEGACY_PATH || path.join(path.dirname(filename), 'orders.json'));
          db.exec('PRAGMA user_version = 1');
        }
      });
    }
    database = db;
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function readOrders(): Promise<Order[]> {
  return getDatabase().prepare('SELECT payload FROM orders ORDER BY created_at DESC, id DESC').all()
    .map((row) => JSON.parse(String(row.payload)) as Order);
}

export async function getOrder(id: string): Promise<Order | undefined> {
  const row = getDatabase().prepare('SELECT payload FROM orders WHERE id = ?').get(id);
  return row ? JSON.parse(String(row.payload)) as Order : undefined;
}

export async function findOrderByIdempotencyKey(key: string, fingerprint?: string): Promise<Order | undefined> {
  const row = getDatabase().prepare('SELECT order_id, fingerprint FROM order_idempotency WHERE key = ?').get(key) as { order_id: string; fingerprint: string | null } | undefined;
  if (!row) return undefined;
  if (row.fingerprint && fingerprint && row.fingerprint !== fingerprint) throw new OrderConflict('Параметры заказа изменились. Проверьте корзину и контакты перед повторной отправкой.');
  const order = getDatabase().prepare('SELECT payload FROM orders WHERE id = ?').get(row.order_id);
  return order ? JSON.parse(String(order.payload)) as Order : undefined;
}

export async function saveOrder(order: Order): Promise<Order> {
  return (await saveOrderWithOptions(order)).order;
}

export async function saveOrderWithOptions(order: Order, options: SaveOrderOptions = {}): Promise<{ order: Order; replayed: boolean }> {
  const db = getDatabase();
  return transaction(db, () => {
    if (options.idempotencyKey) {
      const existing = db.prepare('SELECT order_id, fingerprint FROM order_idempotency WHERE key = ?').get(options.idempotencyKey) as { order_id: string; fingerprint: string | null } | undefined;
      if (existing) {
        if (existing.fingerprint && options.fingerprint && existing.fingerprint !== options.fingerprint) {
          throw new OrderConflict('Параметры заказа изменились. Проверьте корзину и контакты перед повторной отправкой.');
        }
        const row = db.prepare('SELECT payload FROM orders WHERE id = ?').get(existing.order_id);
        if (row) return { order: JSON.parse(String(row.payload)) as Order, replayed: true };
      }
    }
    while (db.prepare('SELECT id FROM orders WHERE id = ?').get(order.id)) order.id = generateOrderId();
    if (!order.accessTokenExpiresAt) order.accessTokenExpiresAt = new Date(Date.parse(order.createdAt) + ORDER_TOKEN_TTL_MS).toISOString();
    if (order.status === 'awaiting_confirmation' || order.status === 'awaiting_payment') {
      const cap = unpaidReservationPieceCap();
      const incoming = new Set(order.items.map((item) => item.pieceId1c).filter((piece): piece is string => Boolean(piece)));
      if (incoming.size > cap) throw new OrderConflict(`В одном заказе можно зарезервировать не более ${cap} кусков.`);
      const ip = options.consent?.ip;
      if (ip && ip !== 'unknown') {
        const row = db.prepare(`SELECT COUNT(*) AS count FROM reservations r
          JOIN orders o ON o.id = r.order_id JOIN consent_log c ON c.order_id = o.id
          WHERE json_extract(o.payload, '$.status') IN ('awaiting_confirmation', 'awaiting_payment') AND c.ip = ?`).get(ip) as { count: number };
        if (Number(row.count) + incoming.size > cap) throw new OrderConflict(`С этого адреса можно зарезервировать не более ${cap} кусков одновременно.`);
      }
    }
    persist(db, order);
    if (options.idempotencyKey) db.prepare('INSERT INTO order_idempotency (key, order_id, created_at, fingerprint) VALUES (?, ?, ?, ?)').run(options.idempotencyKey, order.id, order.createdAt, options.fingerprint ?? null);
    if (options.consent) insertOrderConsent(db, order.id, options.consent.ip, options.consent.version);
    return { order, replayed: false };
  });
}

export async function mutateOrder(id: string, action: (order: Order) => void, options: OrderMutationOptions = {}): Promise<Order | undefined> {
  const db = getDatabase();
  return transaction(db, () => {
    const row = db.prepare('SELECT payload FROM orders WHERE id = ?').get(id);
    if (!row) return undefined;
    const order = JSON.parse(String(row.payload)) as Order;
    action(order);
    const audit = typeof options.audit === 'function' ? options.audit(order) : options.audit;
    if (audit) insertAdminAudit(db, audit.action, audit.ip, id, audit.detail);
    persist(db, order, options.allowReservationConflict);
    return order;
  });
}

export async function updateOrder(id: string, patch: Partial<Order>): Promise<Order | undefined> {
  return mutateOrder(id, (order) => Object.assign(order, patch));
}

export async function reservedPieceIds(): Promise<Set<string>> {
  const db = getDatabase();
  // Витрина читает резервы на каждом рендере каталога: здесь просрочка и уходит, иначе
  // брошенный заказ висел бы на полке до первой записи в базу.
  releaseExpiredReservations(db);
  return new Set(db.prepare('SELECT piece_id FROM reservations').all().map((row) => String(row.piece_id)));
}

// Ответ /api/health читается без авторизации, поэтому наружу идёт только «база жива /
// база не читается»: путь к файлу и текст ошибки остаются в журнале сервера.
export function databaseHealth(): boolean {
  try {
    const db = getDatabase();
    const check = db.prepare('PRAGMA quick_check').get() as { quick_check: string };
    if (check.quick_check !== 'ok') return false;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('CREATE TABLE IF NOT EXISTS health_write_canary (id INTEGER PRIMARY KEY, checked_at TEXT NOT NULL)');
      db.prepare('INSERT INTO health_write_canary (id, checked_at) VALUES (1, ?)').run(new Date().toISOString());
    } finally {
      db.exec('ROLLBACK');
    }
    return true;
  } catch (error) {
    logServerError('orders-db', error);
    return false;
  }
}

export function generateOrderId(): string {
  return 'NH-' + crypto.randomBytes(6).toString('hex').toUpperCase();
}

export function newAccessToken(): string {
  return crypto.randomBytes(16).toString('hex');
}

// =========================================================================
// Серверный пересчёт корзины: цены берутся ТОЛЬКО из переданного каталога
// (того же, что показала витрина — getProducts()), клиентским суммам не
// доверяем. Кусок резервируется и не может быть добавлен дважды.
// =========================================================================
export interface ResolveResult {
  ok: boolean;
  error?: string;
  items?: CartItemResolved[];
  itemsSum?: number;
  hasWeightCheck?: boolean;
}

export function resolveCart(inputs: unknown, reserved: Set<string>, catalog: Product[]): ResolveResult {
  const invalid = (error: string): ResolveResult => ({ ok: false, error });
  if (!Array.isArray(inputs) || !inputs.length) return invalid('Добавьте товары в корзину.');
  if (inputs.length > MAX_CART_LINES) return invalid(`В одном заказе может быть не более ${MAX_CART_LINES} позиций.`);
  const items: CartItemResolved[] = [];
  const selectedPieces = new Set<string>();
  const packQuantities = new Map<string, number>();
  for (const value of inputs) {
    if (!value || typeof value !== 'object' || typeof value.productId !== 'string') return invalid('Некорректная позиция корзины.');
    const input = value as CartItemInput;
    const product = catalog.find((candidate) => candidate.id === input.productId);
    if (!product) return invalid('Один из товаров больше недоступен. Удалите его из корзины.');
    const qty = input.qty ?? MIN_QTY_PER_LINE;
    if (!Number.isSafeInteger(qty) || qty < MIN_QTY_PER_LINE || qty > MAX_QTY_PER_LINE) return invalid(`Количество упаковок должно быть целым числом от ${MIN_QTY_PER_LINE} до ${MAX_QTY_PER_LINE}.`);
    let weightG: number;
    let price: number;
    let rate: number | null;
    let label: string;
    let pieceId1c: string | null = null;
    if (input.kind === 'pack') {
      const index = input.packIdx ?? 0;
      if (product.kind !== 'pack' || !Number.isSafeInteger(index) || index < 0 || !product.packs[index]) return invalid('Выберите доступную фасовку.');
      const pack = product.packs[index];
      const packKey = `${product.id}:${index}`;
      const packQty = (packQuantities.get(packKey) ?? 0) + qty;
      if (packQty > MAX_QTY_PER_LINE) return invalid(`Можно заказать не более ${MAX_QTY_PER_LINE} одинаковых упаковок.`);
      packQuantities.set(packKey, packQty);
      weightG = pack.weightG;
      price = pack.price;
      rate = null;
      label = pack.label;
    } else {
      if (qty !== 1) return invalid('Каждую весовую порцию добавьте отдельной позицией.');
      if (input.kind === 'bulk') {
        const bulk = product.bulk;
        const weight = input.weightG;
        if (!bulk || !Number.isSafeInteger(weight) || weight! < bulk.minG || weight! > bulk.maxG || (weight! - bulk.minG) % bulk.stepG !== 0) return invalid('Выберите вес порции в пределах ползунка.');
        weightG = weight!;
        rate = bulk.pricePerKg;
        price = weightPriceOf(weightG, rate);
        label = `На развес ${formatWeight(weightG)}`;
      } else if (product.kind === 'piece' && input.kind === 'piece') {
        const piece = product.pieces.find((candidate) => candidate.id1c === input.pieceId1c);
        if (!piece) return invalid('Этот кусок больше недоступен. Обновите карточку товара.');
        if (reserved.has(piece.id1c) || selectedPieces.has(piece.id1c)) return invalid('Этот кусок уже зарезервирован. Выберите другой.');
        selectedPieces.add(piece.id1c);
        pieceId1c = piece.id1c;
        weightG = piece.weightG;
        rate = piece.price === undefined ? product.pricePerKg : null;
        price = piecePriceOf(product, weightG, piece.price);
        label = `${product.category === 'leg' ? 'Целая нога' : 'Кусок'} ${formatWeight(weightG)}`;
      } else if (product.kind === 'piece' && input.kind === 'average') {
        weightG = averageWeightOf(product);
        if (!weightG) return invalid('Средний вес этого товара пока не известен. Свяжитесь с лавкой.');
        const fixed = product.category === 'leg' ? product.pieces[0]?.price : undefined;
        rate = fixed === undefined ? product.pricePerKg : null;
        price = piecePriceOf(product, weightG, fixed);
        label = `${product.category === 'leg' ? 'Целая нога' : 'Кусок'} ~${formatWeight(weightG)}`;
      } else if (product.kind === 'piece' && product.category === 'piece' && input.kind === 'custom') {
        if (!Number.isSafeInteger(input.weightG) || input.weightG! < CUT_WEIGHT_MIN_G || input.weightG! > CUT_WEIGHT_MAX_G) return invalid(`Для отреза укажите вес ${CUT_RANGE}.`);
        weightG = input.weightG!;
        rate = product.pricePerKg;
        price = weightPriceOf(weightG, rate);
        label = `Отрез под заказ ~${formatWeight(weightG)}`;
      } else {
        return invalid('Этот вариант покупки недоступен для выбранного товара.');
      }
    }
    if (!Number.isSafeInteger(price) || price <= 0) return invalid('Цена товара пока не подтверждена. Свяжитесь с лавкой.');
    const requiresWeightCheck = input.kind !== 'pack';
    items.push({ uid: crypto.randomUUID(), productId: product.id, category: product.category, title: product.title, label, price, weightG, pricePerKg: rate, requiresWeightCheck, weightConfirmed: !requiresWeightCheck, pieceId1c, qty });
  }
  const reservedPieces = items.filter((item) => item.pieceId1c).length;
  if (reservedPieces > unpaidReservationPieceCap()) return invalid(`В одном заказе можно зарезервировать не более ${unpaidReservationPieceCap()} кусков.`);
  const itemsSum = items.reduce((sum, item) => sum + item.price * item.qty, 0);
  if (!Number.isSafeInteger(itemsSum)) return invalid('Не удалось рассчитать заказ.');
  return { ok: true, items, itemsSum, hasWeightCheck: items.some((item) => item.requiresWeightCheck) };
}

export function formatWeight(weightG: number): string {
  if (weightG >= 1000) {
    return (weightG / 1000).toFixed(1).replace('.', ',') + '\u00A0кг';
  }
  return String(weightG) + '\u00A0г';
}

export function orderStatusRu(status: OrderStatus): string {
  return { awaiting_confirmation: 'Согласуем заказ', awaiting_payment: 'Ожидает оплаты', paid: 'Оплачен', fulfilled: 'Выполнен', cancelled: 'Отменён' }[status];
}

function insertAdminAudit(db: DatabaseSync, action: string, ip: string | null, orderId: string | null = null, detail: string | null = null): void {
  db.prepare('INSERT INTO admin_audit_log (ts, action, order_id, detail, ip) VALUES (?, ?, ?, ?, ?)')
    .run(new Date().toISOString(), action, orderId, detail ? detail.slice(0, 500) : null, ip || 'unknown');
  db.prepare('DELETE FROM admin_audit_log WHERE ts < ?').run(new Date(Date.now() - ADMIN_AUDIT_RETENTION_MS).toISOString());
  db.prepare('DELETE FROM admin_audit_log WHERE id NOT IN (SELECT id FROM admin_audit_log ORDER BY id DESC LIMIT ?)').run(ADMIN_AUDIT_MAX_ROWS);
}

function insertOrderConsent(db: DatabaseSync, orderId: string, ip: string | null, consentVersion = '2026-11-v1'): void {
  db.prepare('INSERT INTO consent_log (ts, order_id, consent_version, ip) VALUES (?, ?, ?, ?)')
    .run(new Date().toISOString(), orderId, consentVersion, ip || 'unknown');
}

export function recordAdminAudit(action: string, ip: string | null, orderId: string | null = null, detail: string | null = null): void {
  insertAdminAudit(getDatabase(), action, ip, orderId, detail);
}

export function readAdminAudit(limit = 40): AdminAuditEntry[] {
  const safeLimit = Math.max(1, Math.min(200, Math.round(limit)));
  return getDatabase()
    .prepare('SELECT id, ts, action, order_id, detail, ip FROM admin_audit_log ORDER BY id DESC LIMIT ?')
    .all(safeLimit)
    .map((row) => ({
      id: Number(row.id),
      ts: String(row.ts),
      action: String(row.action),
      orderId: row.order_id === null ? null : String(row.order_id),
      detail: row.detail === null ? null : String(row.detail),
      ip: String(row.ip),
    }));
}

export function recordOrderConsent(orderId: string, ip: string | null, consentVersion = '2026-11-v1'): void {
  try {
    insertOrderConsent(getDatabase(), orderId, ip, consentVersion);
  } catch (error) {
    logServerError('consent-log', error);
  }
}

export function claimAdminTotpStep(step: number): boolean {
  const res = getDatabase()
    .prepare('UPDATE admin_totp_state SET last_used_step = ? WHERE id = 1 AND last_used_step < ?')
    .run(step, step);
  return Number(res.changes) === 1;
}

export function createAdminSession(jti: string, expiresAt: string): void {
  const db = getDatabase();
  db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').run(new Date().toISOString());
  db.prepare('INSERT INTO admin_sessions (jti, expires_at) VALUES (?, ?)').run(jti, expiresAt);
}

export function validateAdminSession(jti: string, now = Date.now()): boolean {
  return Boolean(getDatabase().prepare('SELECT 1 FROM admin_sessions WHERE jti = ? AND expires_at > ?').get(jti, new Date(now).toISOString()));
}

export function revokeAdminSession(jti: string): void {
  getDatabase().prepare('DELETE FROM admin_sessions WHERE jti = ?').run(jti);
}
