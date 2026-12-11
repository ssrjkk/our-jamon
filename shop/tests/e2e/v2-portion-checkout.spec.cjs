const { test, expect } = require('@playwright/test');

test('v2 retains portion weight after quantity changes and rejects an invalid phone', async ({ page }) => {
  const base = process.env.E2E_STATIC_URL;
  if (!base) throw new Error('E2E_STATIC_URL is required for the v2 storefront test');
  const site = new URL('/site-v2/index.html', base).href;
  await page.addInitScript(() => {
    window.capturedCheckout = [];
    window.open = (url) => {
      window.capturedCheckout.push(url);
      return null;
    };
  });

  await page.goto(site + '#/catalog');
  await page.locator('button[data-cat=piece]').click();
  await page.locator('[data-groups] [data-add="nf-00000208"]').click();
  await page.goto(site + '#/checkout');

  const form = page.locator('[data-order-form]');
  const weight = form.locator('[data-line-weight]');
  await weight.fill('350');
  await form.locator('[data-inc]').click();
  await expect(weight).toHaveValue('350');
  await expect(form.locator('[data-line-measurement]')).toHaveText('350 г × 2 = 700 г');
  const pricePerKg = await page.evaluate(() => window.SITE_DATA.products.find(product => product.id === 'nf-00000208').perKg);
  const total = new Intl.NumberFormat('ru-RU').format(Math.round(pricePerKg * 0.7));
  await expect(form.locator('[data-checkout-total]')).toHaveText(`≈ ${total} ₽`);
  await page.reload();
  await expect(weight).toHaveValue('350');

  await form.locator('#order-name').fill('Локальная проверка');
  const phone = form.locator('#order-phone');
  await phone.fill('12345678901234567890');
  await form.locator('#order-consent').check();
  const submit = form.getByRole('button', { name: 'Открыть черновик в Telegram' });
  await submit.click();
  await expect(phone).toHaveAttribute('aria-invalid', 'true');
  expect(await page.evaluate(() => window.capturedCheckout)).toEqual([]);

  await phone.fill('8 (900) 000-00-00');
  await weight.fill('49');
  await submit.click();
  await expect(weight).toHaveAttribute('aria-invalid', 'true');
  expect(await page.evaluate(() => window.capturedCheckout)).toEqual([]);

  await weight.fill('350');
  await submit.click();
  const [url] = await page.evaluate(() => window.capturedCheckout);
  expect(new URL(url).searchParams.get('text')).toContain('350 г × 2 = 700 г');
  await expect(form.locator('[data-checkout-status]')).toContainText('Telegram не открылся');
});
