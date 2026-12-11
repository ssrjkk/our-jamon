export const validWeight = (value) => Number.isInteger(value) && value >= 50 && value <= 2000;

export function normalizeCheckoutPhone(value) {
  if (typeof value !== 'string' || value.length > 30 || !/^\+?[\d\s()-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, '').replace(/^8/, '7');
  return /^7\d{10}$/.test(digits) ? '+' + digits : null;
}

// Серверная сборка v2 обращается к API со своего origin. В браузер не передаются ключи банка и 1С.
async function request(path, body) {
  const response = await fetch(path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : { cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Сервис временно недоступен. Попробуйте ещё раз.');
  return data;
}

async function resolveItems(form, cart) {
  const { products } = await request('/api/products');
  return cart.flatMap(line => {
    const product = products.find(candidate => candidate.id === line.id);
    if (line.kind === 'weight' && product?.category === 'piece') {
      const weightG = Number(form.elements.namedItem('weight-' + line.id)?.value);
      if (!validWeight(weightG)) {
        throw new Error('Укажите вес каждой порции от 50 до 2 000 г.');
      }
      return Array.from({ length: line.qty }, () => ({ productId: product.id, kind: 'custom', weightG }));
    }
    const packIdx = product?.packs.findIndex(pack => pack.label === line.label) ?? -1;
    if (packIdx < 0) throw new Error('Сейчас недоступна фасовка «' + line.title + ' · ' + line.label + '». Удалите её из корзины для продолжения.');
    return [{ productId: product.id, kind: 'pack', packIdx, qty: line.qty }];
  });
}

const attemptSlot = 'hamon_v2_order_attempt';
let memoryAttempt;
async function attemptKey(body) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)));
  const fingerprint = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  try { memoryAttempt = JSON.parse(sessionStorage.getItem(attemptSlot)) || memoryAttempt; } catch { /* private browsing */ }
  if (memoryAttempt?.fingerprint !== fingerprint) {
    const random = crypto.getRandomValues(new Uint8Array(16));
    memoryAttempt = { fingerprint, key: Array.from(random, b => b.toString(16).padStart(2, '0')).join('') };
    try { sessionStorage.setItem(attemptSlot, JSON.stringify(memoryAttempt)); } catch { /* private browsing */ }
  }
  return memoryAttempt.key;
}

export function createBankCheckout(form, status, consume) {
  const button = form.querySelector('.summary-submit');
  const instruction = form.querySelector('[data-checkout-instruction]');
  const receipt = document.createElement('div');
  receipt.className = 'summary-note';
  receipt.setAttribute('aria-live', 'polite');
  instruction.after(receipt);
  document.querySelector('[data-checkout-intro]').textContent = 'Оформление без регистрации. Проверьте расчёт перед подтверждением заказа.';
  form.querySelector('[data-server-payment]').hidden = false;
  form.querySelector('[data-messenger-field]').hidden = false;
  for (const field of form.querySelectorAll('[data-comment-field], [data-contact-payment], [data-order-email], [data-copy-order], [data-contact-number]')) field.hidden = true;
  for (const note of document.querySelectorAll('[data-cart-note], [data-approx-note]')) note.textContent = 'Точный вес и сумму подтвердим при сборке.';
  instruction.textContent = 'Стоимость товаров и доставки проверим по данным магазина.';
  let revision = 0;
  let approved;
  let busy = false;
  function reset() {
    revision++;
    approved = null;
    receipt.replaceChildren();
    button.textContent = 'Рассчитать заказ';
  }
  reset();

  async function submit(values, cart) {
    if (busy) return;
    const current = revision;
    busy = true;
    button.disabled = true;
    const ordered = cart.map(line => ({ ...line }));
    try {
      const deliveryId = values.method === 'pickup' ? 'pickup' : form.elements.carrier.value;
      if (!approved) {
        status('Проверяем наличие и стоимость…');
        const items = await resolveItems(form, ordered);
        const { quote } = await request('/api/cart', { items, deliveryId });
        if (revision !== current) return;
        if (quote.catalogOrderBlocked) throw new Error('Обмен с 1С временно недоступен. Повторите расчёт позже.');
        const rub = value => new Intl.NumberFormat('ru-RU').format(value) + ' ₽';
        const lines = quote.items.map(line => line.title + ' · ' + line.label + ' × ' + line.qty + ' — ' + rub(line.price * line.qty));
        lines.push('Доставка — ' + (quote.delivery.cost === null ? 'по согласованию' : rub(quote.delivery.cost)));
        lines.push('Итого — ' + (quote.total === null ? 'после согласования' : rub(quote.total)));
        if (quote.demo) lines.push('Тестовый режим. Деньги не списываются.');
        receipt.replaceChildren(...lines.map(text => Object.assign(document.createElement('p'), { textContent: text })));
        approved = { items, expectedItemsSum: quote.itemsSum, expectedDeliveryCost: quote.delivery.cost };
        button.textContent = 'Подтвердить заказ';
        status(quote.needsConfirmation ? 'Перед оплатой лавка подтвердит вес или доставку.' : 'Проверьте итог и подтвердите заказ.');
        return;
      }
      const body = { ...approved, deliveryId, deliveryAddress: deliveryId === 'pickup' ? '' : values.address,
        customer: { name: values.name, phone: values.phone }, paymentMethod: values.payment,
        consent: values.consent, messenger: form.elements.messenger.value };
      const key = await attemptKey(body);
      if (revision !== current) return;
      status('Оформляем заказ…');
      const order = await request('/api/orders', { ...body, idempotencyKey: key });
      if (!order.orderId) throw new Error('Не получен номер заказа. Повторите запрос с теми же данными.');
      consume(ordered);
      memoryAttempt = undefined;
      try { sessionStorage.removeItem(attemptSlot); } catch { /* private browsing */ }
      location.assign('/order/' + encodeURIComponent(order.orderId));
    } catch (error) {
      if (current === revision) {
        reset();
        status(error instanceof TypeError || error instanceof SyntaxError ? 'Нет ответа от сервера. Повторите запрос с теми же данными.' : error.message, true);
      }
    } finally {
      busy = false;
      button.disabled = false;
    }
  }
  return { reset, submit };
}
