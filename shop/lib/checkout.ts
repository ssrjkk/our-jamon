import crypto from 'node:crypto';
import { isDemoMode } from './config';
import { resolveDelivery } from './delivery';
import { loadCatalog } from './products';
import { getOrder, mutateOrder, OrderConflict, reservedPieceIds, resolveCart } from './orders';
import { activePaymentIdsOf, paymentIdsOf, paymentStateIsTerminal } from './payment-registry';
import { createTbankPayment, fetchTbankPaymentState, fetchTbankSbpQr } from './tbank';
import { CartQuote, Order } from './types';

export class CheckoutError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export async function quoteCart(items: unknown, deliveryId: unknown, address?: string): Promise<CartQuote> {
  if (typeof deliveryId !== 'string') throw new CheckoutError('Выберите способ получения заказа.');
  let catalog;
  try { catalog = await loadCatalog(); }
  catch { throw new CheckoutError('Каталог временно недоступен. Попробуйте позже или свяжитесь с лавкой.', 503); }
  const resolved = resolveCart(items, await reservedPieceIds(), catalog.products);
  if (!resolved.ok || !resolved.items || resolved.itemsSum === undefined) throw new CheckoutError(resolved.error || 'Не удалось рассчитать корзину.', 409);
  const delivery = resolveDelivery(deliveryId, resolved.itemsSum, address);
  if (!delivery) throw new CheckoutError('Выберите доступный способ получения заказа.');
  if (delivery.cost !== null && !Number.isSafeInteger(resolved.itemsSum + delivery.cost)) throw new CheckoutError('Не удалось рассчитать итоговую сумму.');
  return {
    items: resolved.items,
    itemsSum: resolved.itemsSum,
    delivery,
    total: delivery.cost === null ? null : resolved.itemsSum + delivery.cost,
    needsConfirmation: Boolean(resolved.hasWeightCheck || delivery.cost === null),
    demo: isDemoMode(),
    catalogOrderBlocked: !isDemoMode() && Boolean(process.env.ONEC_API_URL?.trim()) && catalog.origin !== 'onec',
  };
}

export async function initializeOrderPayment(id: string, baseUrl: string, retryConfirmed = false): Promise<Order | undefined> {
  let start = false;
  let reconcilePaymentId: string | undefined;
  let reconcileToken: string | undefined;
  let uncertain = false;
  const attempt = new Date().toISOString();
  const returnTicket = crypto.randomBytes(24).toString('hex');
  const returnTicketHash = crypto.createHash('sha256').update(returnTicket).digest('hex');
  const pending = await mutateOrder(id, (order) => {
    if (order.demo !== isDemoMode()) throw new OrderConflict('Этот заказ создан в другом режиме магазина. Свяжитесь с лавкой.');
    if (order.paymentMethod === 'pay_on_pickup') return;
    if (order.status !== 'awaiting_payment' || order.total === null || order.delivery.cost === null
      || order.items.some((item) => item.requiresWeightCheck && !item.weightConfirmed)) throw new OrderConflict('Сначала нужно согласовать вес и доставку.');
    const active = activePaymentIdsOf(order);
    if (active.length) {
      if (order.paymentUrl && !order.paymentError) return;
      if (!retryConfirmed) {
        const now = Date.now();
        if (order.paymentReconcileId === active[0] && order.paymentReconcileAt && now - Date.parse(order.paymentReconcileAt) < 60000) {
          throw new OrderConflict('Сверка платежа уже выполняется. Повторите чуть позже.');
        }
        reconcilePaymentId = active[0];
        reconcileToken = crypto.randomUUID();
        order.paymentReconcileId = reconcilePaymentId;
        order.paymentReconcileAt = new Date(now).toISOString();
        order.paymentReconcileToken = reconcileToken;
        order.paymentError = true;
        return;
      }
      order.paymentError = false;
    }
    if ((order.paymentInitUncertain || order.paymentReviewRequired) && !retryConfirmed) {
      order.paymentError = true;
      uncertain = true;
      return;
    }
    if (order.paymentInitAt && Date.now() - Date.parse(order.paymentInitAt) < 60000) throw new OrderConflict('Ссылка на оплату уже формируется. Повторите чуть позже.');
    order.paymentInitAt = attempt;
    order.paymentInitUncertain = undefined;
    order.paymentReviewRequired = undefined;
    order.paymentReviewReason = undefined;
    order.paymentReconcileId = undefined;
    order.paymentReconcileAt = undefined;
    order.paymentReconcileToken = undefined;
    order.returnTicketHash = returnTicketHash;
    order.returnTicketExpiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    start = true;
  });
  if (!pending || uncertain) return pending;
  if (reconcilePaymentId && reconcileToken) {
    const state = await fetchTbankPaymentState(reconcilePaymentId);
    let terminal = false;
    let applied = false;
    await mutateOrder(id, (order) => {
      if (order.paymentReconcileId !== reconcilePaymentId || order.paymentReconcileToken !== reconcileToken) return;
      applied = true;
      order.paymentReconcileId = undefined;
      order.paymentReconcileAt = undefined;
      order.paymentReconcileToken = undefined;
      if (state.ok && state.status === 'CONFIRMED') {
        order.paymentStates = { ...order.paymentStates, [reconcilePaymentId!]: 'confirmed' };
        order.paymentReviewRequired = undefined;
        order.paymentReviewReason = undefined;
        if (order.status === 'awaiting_payment') {
          order.status = 'paid';
          order.paidPaymentId = reconcilePaymentId;
          order.paymentError = false;
        }
        return;
      }
      const next = state.ok ? state.status === 'REFUNDED' ? 'refunded'
        : state.status === 'CANCELED' ? 'cancelled'
        : state.status === 'REJECTED' ? 'rejected'
        : state.status === 'DEADLINE_EXPIRED' ? 'expired'
        : undefined : undefined;
      if (!next) {
        order.paymentError = true;
        order.paymentReviewRequired = true;
        order.paymentReviewReason = `payment_state_${state.status || 'unavailable'}`;
        return;
      }
      terminal = true;
      order.paymentStates = { ...order.paymentStates, [reconcilePaymentId!]: next };
      order.paymentReviewRequired = undefined;
      order.paymentReviewReason = undefined;
      if (order.paymentId === reconcilePaymentId) {
        order.paymentId = undefined;
        order.paymentUrl = undefined;
        order.sbpPayloadUrl = undefined;
        order.sbpQrSvg = undefined;
      }
      order.paymentError = false;
    }, { allowReservationConflict: true });
    if (applied && terminal) return initializeOrderPayment(id, baseUrl, true);
    return getOrder(id);
  }
  if (!start) return pending;
  const payment = await createTbankPayment({
    orderId: pending.id,
    amountRub: pending.total!,
    items: pending.items,
    description: `Заказ ${pending.id} · Наш Хамон`,
    customerPhone: pending.customer.phone,
    baseUrl,
    returnUrl: `${baseUrl.replace(/\/$/, '')}/api/order-return?id=${encodeURIComponent(pending.id)}&ticket=${returnTicket}`,
    paymentMethod: pending.paymentMethod ?? 'card',
  });
  await mutateOrder(id, (order) => {
    if (order.status !== 'awaiting_payment') return;
    if (payment.paymentId) {
      if (!paymentIdsOf(order).includes(payment.paymentId)) order.paymentIds = [...(order.paymentIds ?? []), payment.paymentId];
      if (!order.paymentStates?.[payment.paymentId]) order.paymentStates = { ...order.paymentStates, [payment.paymentId]: 'pending' };
    }
    if (order.paymentInitAt !== attempt) return;
    order.paymentInitAt = undefined;
    order.paymentInitUncertain = payment.uncertain ? true : undefined;
    const terminal = payment.paymentId ? paymentStateIsTerminal(order.paymentStates?.[payment.paymentId]) : false;
    order.paymentError = !payment.ok || terminal;
    if (payment.ok && payment.paymentId && !terminal) {
      order.paymentId = payment.paymentId;
      order.paymentUrl = payment.paymentUrl;
      if (payment.sbpPayloadUrl) order.sbpPayloadUrl = payment.sbpPayloadUrl;
      if (payment.sbpQrSvg) order.sbpQrSvg = payment.sbpQrSvg;
    } else if (payment.paymentId && terminal) {
      order.paymentId = undefined;
      order.paymentUrl = undefined;
      order.sbpPayloadUrl = undefined;
      order.sbpQrSvg = undefined;
    }
  });
  return getOrder(id);
}

export async function ensureOrderSbpQr(id: string, baseUrl: string): Promise<Order | undefined> {
  let order = await getOrder(id);
  if (!order) return undefined;
  if (order.paymentMethod === 'pay_on_pickup') throw new OrderConflict('Для заказа с оплатой при получении QR СБП не требуется.');
  if (order.status !== 'awaiting_payment') throw new OrderConflict('Заказ ещё не готов к оплате или уже закрыт.');
  if (order.sbpQrSvg && order.sbpPayloadUrl) return order;
  if (!order.paymentId) {
    order = await initializeOrderPayment(id, baseUrl);
    if (!order?.paymentId) return order;
    if (order.sbpQrSvg && order.sbpPayloadUrl) return order;
  }
  const paymentId = order.paymentId;
  const qr = await fetchTbankSbpQr(paymentId);
  if (!qr.ok) return getOrder(id);
  return mutateOrder(id, (current) => {
    if (current.status !== 'awaiting_payment' || current.paymentId !== paymentId || paymentStateIsTerminal(current.paymentStates?.[paymentId])) return;
    if (qr.sbpPayloadUrl) current.sbpPayloadUrl = qr.sbpPayloadUrl;
    if (qr.sbpQrSvg) current.sbpQrSvg = qr.sbpQrSvg;
  });
}
