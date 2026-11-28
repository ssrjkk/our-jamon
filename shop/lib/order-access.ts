import { cookies } from 'next/headers';
import { adminIpAllowed, equalSecrets, isAdmin } from './admin';
import { getOrder } from './orders';
import { Order } from './types';

export function orderCookieName(id: string): string {
  return `nh_order_${id}`;
}

export async function getAuthorizedOrder(id: string, token?: string | null, address?: string | null): Promise<Order | undefined> {
  const order = await getOrder(id);
  if (!order) return undefined;
  const cookie = (await cookies()).get(orderCookieName(id))?.value;
  const expiresAt = order.accessTokenExpiresAt ? Date.parse(order.accessTokenExpiresAt) : Date.parse(order.createdAt) + 30 * 24 * 60 * 60 * 1000;
  const tokenValid = Number.isFinite(expiresAt) && expiresAt > Date.now();
  if (tokenValid && ((typeof token === 'string' && equalSecrets(token, order.accessToken)) || (cookie && equalSecrets(cookie, order.accessToken)))) return order;
  return adminIpAllowed(address) && await isAdmin() ? order : undefined;
}
