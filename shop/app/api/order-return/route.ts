import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getOrder, mutateOrder } from '@/lib/orders';
import { orderCookieName } from '@/lib/order-access';

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') || '';
  const ticket = req.nextUrl.searchParams.get('ticket') || '';
  if (!/^NH-[A-F0-9]{12}$/.test(id) || !/^[a-f0-9]{48}$/.test(ticket)) return NextResponse.json({ error: 'Ссылка возврата недействительна' }, { status: 404 });
  const order = await getOrder(id);
  if (!order?.returnTicketHash || !order.returnTicketExpiresAt || Date.parse(order.returnTicketExpiresAt) <= Date.now()) {
    return NextResponse.json({ error: 'Ссылка возврата недействительна' }, { status: 404 });
  }
  const hash = crypto.createHash('sha256').update(ticket).digest('hex');
  if (!safeEqual(hash, order.returnTicketHash)) return NextResponse.json({ error: 'Ссылка возврата недействительна' }, { status: 404 });
  let consumed = false;
  await mutateOrder(id, (current) => {
    if (current.returnTicketHash !== hash || !current.returnTicketExpiresAt || Date.parse(current.returnTicketExpiresAt) <= Date.now()) return;
    current.returnTicketHash = undefined;
    current.returnTicketExpiresAt = undefined;
    consumed = true;
  }, { allowReservationConflict: true });
  if (!consumed) return NextResponse.json({ error: 'Ссылка возврата уже использована' }, { status: 404 });
  const configuredOrigin = process.env.SHOP_URL?.trim();
  if (process.env.NODE_ENV === 'production' && !configuredOrigin) return NextResponse.json({ error: 'Адрес магазина не настроен' }, { status: 503 });
  const response = NextResponse.redirect(new URL(`/order/${encodeURIComponent(id)}`, configuredOrigin || req.nextUrl.origin), 303);
  response.cookies.set(orderCookieName(id), order.accessToken, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 24 * 60 * 60, path: '/' });
  return response;
}
