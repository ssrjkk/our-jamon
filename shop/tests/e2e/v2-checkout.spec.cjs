const { test, expect } = require('@playwright/test');

test('v2 сохраняет заказ с СБП один раз при потере ответа', async ({ page }) => {
  const items = encodeURIComponent(JSON.stringify([['nf-00000185', 2]]));
  await page.goto('/site-v2/index.html#/checkout?items=' + items);
  const form = page.locator('[data-order-form]');
  await form.getByLabel('Имя', { exact: true }).fill('Тест');
  await form.getByLabel('Телефон', { exact: true }).fill('+79000000000');
  await form.locator('[name=bankMethod][value=sbp]').check();
  await form.locator('[name=consent]').check();
  const replies = [];
  await page.route('**/api/orders', async route => {
    const response = await route.fetch();
    replies.push(await response.json());
    if (replies.length === 1) return route.abort();
    await route.fulfill({ response });
  });
  const calculate = form.getByRole('button', { name: 'Рассчитать заказ' });
  const confirm = form.getByRole('button', { name: 'Подтвердить заказ' });
  await calculate.click();
  await confirm.click();
  await expect(form.locator('[data-checkout-status]')).toContainText('Нет ответа');
  await calculate.click();
  await confirm.click();
  await expect(page).toHaveURL(/\/order\/NH-/);
  expect(replies).toHaveLength(2);
  expect(replies[1]).toMatchObject({ replayed: true, orderId: replies[0].orderId, paymentMethod: 'sbp' });
});
