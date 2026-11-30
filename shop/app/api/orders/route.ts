import { NextRequest, NextResponse } from 'next/server';
import { Order, PaymentMethod } from '@/lib/types';
import {
  saveOrderWithOptions,
  findOrderByIdempotencyKey,
  readOrders,
  readAdminAudit,
  generateOrderId,
  newAccessToken,
  OrderConflict,
} from '@/lib/orders';
import { CheckoutError, initializeOrderPayment, quoteCart } from '@/lib/checkout';
import { orderCookieName } from '@/lib/order-access';
import { catalogHealth } from '@/lib/products';
import { syncOrderToOneC } from '@/lib/onec';
import { adminIpAllowed, isAdmin } from '@/lib/admin';
import { requestOriginAllowed } from '@/lib/config';
import { clientAddress, guardAttempts } from '@/lib/rate-limit';
import { logServerError } from '@/lib/server-log';
import { readJsonRequest, RequestBodyTooLarge } from '@/lib/request-body';
import { checkoutFingerprint } from '@/lib/idempotency';

export async function POST(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (!requestOriginAllowed(origin, req.headers.get('host'), req.nextUrl.origin)) return NextResponse.json({ error: 'Недопустимый источник запроса.' }, { status: 403 });
  const limited = guardAttempts('order', req.headers, 20, 60000);
  if (limited) return limited;
  let body: unknown;
  try { body = await readJsonRequest(req, 96 * 1024); } catch (error) {
    if (error instanceof RequestBodyTooLarge) return NextResponse.json({ error: 'Заказ слишком большой' }, { status: 413 });
    throw error;
  }
  if (!body || typeof body !== 'object' || !('customer' in body) || !body.customer || typeof body.customer !== 'object') return NextResponse.json({ error: 'Укажите данные для связи.' }, { status: 400 });
  const idempotencyKey = 'idempotencyKey' in body && typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) return NextResponse.json({ error: 'Некорректный ключ оформления.' }, { status: 400 });
  const customer = body.customer;
  if (!('name' in customer) || typeof customer.name !== 'string' || !customer.name.trim() || customer.name.length > 100) return NextResponse.json({ error: 'Укажите ваше имя.' }, { status: 400 });
  if (!('phone' in customer) || typeof customer.phone !== 'string' || customer.phone.length > 30 || !/^[+\d\s()-]+$/.test(customer.phone)) return NextResponse.json({ error: 'Введите полный номер телефона.' }, { status: 400 });
  const digits = customer.phone.replace(/\D/g, '').replace(/^8/, '7');
  if (!/^7\d{10}$/.test(digits)) return NextResponse.json({ error: 'Введите номер +7 и 10 цифр.' }, { status: 400 });
  if (!('consent' in body) || body.consent !== true) return NextResponse.json({ error: 'Подтвердите согласие на обработку данных для заказа.' }, { status: 400 });
  if (!('items' in body) || !('deliveryId' in body)) return NextResponse.json({ error: 'Некорректная корзина.' }, { status: 400 });
  const address = 'deliveryAddress' in body ? body.deliveryAddress : '';
  if (typeof address !== 'string' || address.length > 500) return NextResponse.json({ error: 'Проверьте адрес получения заказа.' }, { status: 400 });
  if (body.deliveryId !== 'pickup' && !address.trim()) return NextResponse.json({ error: 'Укажите адрес доставки или пункта выдачи.' }, { status: 400 });
  const messenger = 'messenger' in body ? body.messenger : 'SMS';
  if (messenger !== 'Telegram' && messenger !== 'WhatsApp' && messenger !== 'SMS') return NextResponse.json({ error: 'Выберите способ связи.' }, { status: 400 });
  const rawPaymentMethod = 'paymentMethod' in body ? body.paymentMethod : 'card';
  if (rawPaymentMethod !== 'card' && rawPaymentMethod !== 'sbp' && rawPaymentMethod !== 'pay_on_pickup') {
    return NextResponse.json({ error: 'Выберите доступный способ оплаты.' }, { status: 400 });
  }
  if (rawPaymentMethod === 'pay_on_pickup' && body.deliveryId !== 'pickup') {
    return NextResponse.json({ error: 'Оплата при получении доступна только для самовывоза.' }, { status: 400 });
  }
  const paymentMethod: PaymentMethod = rawPaymentMethod;
  const fingerprint = checkoutFingerprint({
    customer: { name: customer.name.trim(), phone: '+' + digits },
    deliveryId: body.deliveryId,
    deliveryAddress: address.trim(),
    messenger,
    paymentMethod,
    items: body.items,
    expectedItemsSum: 'expectedItemsSum' in body ? body.expectedItemsSum : undefined,
    expectedDeliveryCost: 'expectedDeliveryCost' in body ? body.expectedDeliveryCost : undefined,
  });
  let replay: Order | undefined;
  try { replay = await findOrderByIdempotencyKey(idempotencyKey, fingerprint); } catch (error) {
    if (error instanceof OrderConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    logServerError('order-create', error);
    return NextResponse.json({ error: 'Не удалось сохранить заказ. Попробуйте позже или свяжитесь с лавкой.' }, { status: 503 });
  }
  if (replay) {
    const response = NextResponse.json({ orderId: replay.id, status: replay.status, paymentMethod: replay.paymentMethod ?? 'card', paymentUrl: replay.paymentUrl || null, sbpPayloadUrl: replay.sbpPayloadUrl || null, paymentError: Boolean(replay.paymentError), total: replay.total, demo: replay.demo, replayed: true }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
    response.cookies.set(orderCookieName(replay.id), replay.accessToken, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 24 * 60 * 60, path: '/' });
    return response;
  }
  try {
    const quote = await quoteCart(body.items, body.deliveryId, address.trim());
    if (quote.catalogOrderBlocked) {
      return NextResponse.json({ error: 'Каталог 1С временно недоступен. Оформление приостановлено, чтобы не продать товар по резервному прайсу.', quote }, { status: 503 });
    }
    if (!('expectedItemsSum' in body) || body.expectedItemsSum !== quote.itemsSum || !('expectedDeliveryCost' in body) || body.expectedDeliveryCost !== quote.delivery.cost) {
      return NextResponse.json({ error: 'Стоимость обновилась. Проверьте расчёт и отправьте заказ ещё раз.', quote }, { status: 409 });
    }
    const now = new Date().toISOString();
    const order: Order = {
      id: generateOrderId(), accessToken: newAccessToken(), createdAt: now, consentedAt: now, demo: quote.demo,
      customer: { name: customer.name.trim(), phone: '+' + digits }, delivery: quote.delivery, messenger,
      paymentMethod,
      items: quote.items, itemsSum: quote.itemsSum, total: quote.total,
      status: quote.needsConfirmation ? 'awaiting_confirmation' : 'awaiting_payment',
    };
    const savedResult = await saveOrderWithOptions(order, { idempotencyKey, fingerprint, consent: { ip: clientAddress(req.headers) } });
    let saved = savedResult.order;
    if (savedResult.replayed) {
      const response = NextResponse.json({ orderId: saved.id, status: saved.status, paymentMethod: saved.paymentMethod ?? 'card', paymentUrl: saved.paymentUrl || null, sbpPayloadUrl: saved.sbpPayloadUrl || null, paymentError: Boolean(saved.paymentError), total: saved.total, demo: saved.demo, replayed: true }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
      response.cookies.set(orderCookieName(saved.id), saved.accessToken, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 24 * 60 * 60, path: '/' });
      return response;
    }
    if (saved.status === 'awaiting_payment' && saved.paymentMethod !== 'pay_on_pickup') {
      saved = await initializeOrderPayment(saved.id, process.env.SHOP_URL || req.nextUrl.origin) || saved;
    }
    await syncOrderToOneC(saved);
    const response = NextResponse.json({ orderId: saved.id, status: saved.status, paymentMethod: saved.paymentMethod ?? 'card', paymentUrl: saved.paymentUrl || null, sbpPayloadUrl: saved.sbpPayloadUrl || null, paymentError: Boolean(saved.paymentError), total: saved.total, demo: saved.demo }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
    response.cookies.set(orderCookieName(saved.id), saved.accessToken, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 24 * 60 * 60, path: '/' });
    return response;
  } catch (error) {
    if (error instanceof CheckoutError) {
      if (error.status >= 500) logServerError('order-create', error);
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof OrderConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    logServerError('order-create', error);
    return NextResponse.json({ error: 'Не удалось сохранить заказ. Попробуйте позже или свяжитесь с лавкой.' }, { status: 503 });
  }
}

export async function GET(req?: NextRequest) {
  if (req && !adminIpAllowed(clientAddress(req.headers))) {
    return NextResponse.json({ error: 'Доступ с этого адреса запрещён' }, { status: 403 });
  }
  if (!(await isAdmin())) {
    return NextResponse.json({ error: 'Требуется авторизация администратора' }, { status: 401 });
  }
  const orders = await readOrders();
  const audit = readAdminAudit(30);
  return NextResponse.json({ orders, catalog: catalogHealth(), audit });
}
