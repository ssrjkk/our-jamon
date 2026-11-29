import crypto from 'node:crypto';
import { mutateOrder, OrderConflict } from './orders';
import { Order, PaymentOperation } from './types';

export const PAYMENT_OPERATION_LEASE_MS = 2 * 60 * 1000;

export type PaymentOperationKind = PaymentOperation['kind'];
type AuditInput = { ip: string | null };

export type PaymentOperationClaim =
  | { state: 'claimed'; order: Order; operationId: string }
  | { state: 'busy'; retryAfterSeconds: number }
  | { state: 'confirmation-required'; order: Order }
  | { state: 'done'; order: Order }
  | { state: 'missing' };

export function paidPaymentIdOf(order: Pick<Order, 'status' | 'paidPaymentId' | 'paymentId'>): string | undefined {
  return order.paidPaymentId ?? (order.status === 'paid' || order.status === 'fulfilled' ? order.paymentId : undefined);
}

export function refundTargetsOf(order: Order): string[] {
  const accounted = paidPaymentIdOf(order);
  return [...new Set([...(accounted ? [accounted] : []), ...(order.refundPaymentIds ?? [])])]
    .filter((paymentId) => paymentId && !order.refundedPaymentIds?.includes(paymentId));
}

export async function claimPaymentOperation(
  id: string,
  kind: PaymentOperationKind,
  retryConfirmed: boolean,
  markCodes?: Record<string, string[]>,
  now = Date.now(),
  audit?: AuditInput,
): Promise<PaymentOperationClaim> {
  let outcome: PaymentOperationClaim = { state: 'missing' };
  let claimedOperationId: string | undefined;
  const order = await mutateOrder(id, (current) => {
    const previous = current.paymentOperation;
    if (kind === 'refund') {
      if (current.paymentMethod === 'pay_on_pickup') throw new OrderConflict('Для оплаты при получении возврат через Т-Банк недоступен.');
      if (current.status !== 'paid' && current.status !== 'fulfilled' && current.status !== 'cancelled') throw new OrderConflict('Возврат доступен только для оплаченного заказа.');
      if (current.status === 'cancelled' && refundTargetsOf(current).length === 0) {
        outcome = { state: 'done', order: current };
        return;
      }
    } else {
      if (current.paymentMethod === 'pay_on_pickup') throw new OrderConflict('Для оплаты при получении закрывающий чек Т-Банка не формируется.');
      if ((current.status !== 'paid' && current.status !== 'fulfilled') || !paidPaymentIdOf(current) || current.total === null) {
        throw new OrderConflict('Закрывающий чек ФФД 1.2 отправляется только после подтверждённой оплаты.');
      }
      if (current.closingReceiptSentAt || current.closingReceiptExternalId) {
        current.closingReceiptSentAt ??= new Date().toISOString();
        outcome = { state: 'done', order: current };
        return;
      }
      current.closingReceiptRequestId ??= crypto.randomUUID();
    }
    if (previous?.state === 'running' && now - Date.parse(previous.startedAt) < PAYMENT_OPERATION_LEASE_MS) {
      outcome = { state: 'busy', retryAfterSeconds: Math.max(1, Math.ceil((Date.parse(previous.startedAt) + PAYMENT_OPERATION_LEASE_MS - now) / 1000)) };
      return;
    }
    if (previous && previous.kind !== kind && (previous.state === 'needs_attention' || previous.state === 'running')) {
      outcome = { state: 'confirmation-required', order: current };
      return;
    }
    if (previous?.kind === kind && (previous.state === 'needs_attention' || previous.state === 'running') && !retryConfirmed) {
      outcome = { state: 'confirmation-required', order: current };
      return;
    }
    const operation: PaymentOperation = {
      id: crypto.randomUUID(),
      kind,
      state: 'running',
      startedAt: new Date(now).toISOString(),
      attempt: previous?.kind === kind ? previous.attempt + 1 : 1,
      ...(kind === 'closing_receipt' && (markCodes ?? previous?.markCodes) ? { markCodes: markCodes ?? previous?.markCodes } : {}),
    };
    current.paymentOperation = operation;
    claimedOperationId = operation.id;
    outcome = { state: 'claimed', order: current, operationId: operation.id };
  }, {
    audit: (current) => current.paymentOperation?.id === claimedOperationId && claimedOperationId
      ? { action: kind === 'refund' ? 'refund_started' : 'closing_receipt_started', ip: audit?.ip ?? null, detail: `attempt=${current.paymentOperation?.attempt ?? 1}` }
      : undefined,
  });
  return order ? outcome : { state: 'missing' };
}

export async function touchPaymentOperation(id: string, operationId: string): Promise<boolean> {
  let active = false;
  await mutateOrder(id, (order) => {
    if (order.paymentOperation?.id !== operationId || order.paymentOperation.state !== 'running') return;
    order.paymentOperation.startedAt = new Date().toISOString();
    active = true;
  });
  return active;
}

export async function markPaymentRefunded(id: string, operationId: string, paymentId: string): Promise<void> {
  await mutateOrder(id, (order) => {
    if (order.paymentOperation?.id !== operationId || order.paymentOperation.state !== 'running') return;
    order.refundedPaymentIds = [...new Set([...(order.refundedPaymentIds ?? []), paymentId])];
    order.paymentStates = { ...order.paymentStates, [paymentId]: 'refunded' };
  });
}

export async function failPaymentOperation(id: string, operationId: string, error: string, audit?: AuditInput): Promise<Order | undefined> {
  return mutateOrder(id, (order) => {
    if (order.paymentOperation?.id !== operationId || order.paymentOperation.state !== 'running') return;
    order.paymentOperation.state = 'needs_attention';
    order.paymentOperation.finishedAt = new Date().toISOString();
    order.paymentOperation.error = error.slice(0, 200);
  }, {
    audit: (order) => order.paymentOperation?.id === operationId && order.paymentOperation.state === 'needs_attention'
      ? { action: order.paymentOperation.kind === 'refund' ? 'refund_failed' : 'closing_receipt_failed', ip: audit?.ip ?? null, detail: error.slice(0, 200) }
      : undefined,
  });
}

export async function completePaymentRefund(id: string, operationId: string, audit?: AuditInput): Promise<Order | undefined> {
  let completed = false;
  const order = await mutateOrder(id, (current) => {
    if (current.paymentOperation?.id !== operationId || current.paymentOperation.state !== 'running' || refundTargetsOf(current).length > 0) return;
    current.status = 'cancelled';
    current.paymentOperation.state = 'succeeded';
    current.paymentOperation.finishedAt = new Date().toISOString();
    current.paymentOperation.error = undefined;
    completed = true;
  }, {
    audit: (current) => completed && current.paymentOperation?.id === operationId
      ? { action: 'refund_payment_ok', ip: audit?.ip ?? null }
      : undefined,
  });
  return completed ? order : undefined;
}

export async function completeClosingReceipt(id: string, operationId: string, audit?: AuditInput): Promise<Order | undefined> {
  let completed = false;
  const order = await mutateOrder(id, (current) => {
    if (current.paymentOperation?.id !== operationId || current.paymentOperation.state !== 'running' || (current.status !== 'paid' && current.status !== 'fulfilled')) return;
    current.closingReceiptSentAt = new Date().toISOString();
    current.paymentOperation.state = 'succeeded';
    current.paymentOperation.finishedAt = new Date().toISOString();
    current.paymentOperation.error = undefined;
    completed = true;
  }, {
    audit: (current) => completed && current.paymentOperation?.id === operationId
      ? { action: 'closing_receipt_ok', ip: audit?.ip ?? null, detail: current.closingReceiptExternalId }
      : undefined,
  });
  return completed ? order : undefined;
}
