const { test, expect, request: requestFactory } = require('@playwright/test');
const assert = require('node:assert/strict');
const AxeBuilder = require('@axe-core/playwright').default;
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Ожидания вычисляются из собранного прайса 0711 (lib/catalog.json).
// В этом файле нет артикулов, цен и количеств, придуманных для теста.
const catalog = require('../../lib/catalog.json');
const { createOrder, loginAdmin, готовККлику, добавитьВКорзину, открытьСтатичнуюКорзину } = require('./helpers.cjs');
const root = path.resolve(__dirname, '../..');
const shots = path.join(root, 'test-results/screenshots');
fs.mkdirSync(shots, { recursive: true });
const original = path.join(root, 'data/orders.json');
const originalHash = fs.existsSync(original) ? crypto.createHash('sha256').update(fs.readFileSync(original)).digest('hex') : null;
const staticURL = process.env.E2E_STATIC_URL || 'http://127.0.0.1:8765';

const PRICED = catalog.products;
const PENDING = catalog.previews;
const ENTRIES = new Map([...PRICED, ...PENDING].map((entry) => [entry.id, entry]));
const CATEGORY_TITLES = Object.fromEntries(catalog.categories.map((category) => [category.cat, category.title]));
const KITS = Object.fromEntries(catalog.kits.map((kit) => [kit.id, kit]));
const CATS = catalog.categories.map((category) => category.cat);

const rateOf = (id) => ENTRIES.get(id).pricePerKg;
const packOf = (id, index = 0) => ENTRIES.get(id).packs[index];
const cutPrice = (id, weightG) => Math.round(weightG * rateOf(id) / 1000);
const per100 = (id) => Math.round(packOf(id).price * 100 / packOf(id).weightG);
const kitPrice = (id) => KITS[id].items.reduce((sum, item) => sum + packOf(item.productId, item.packIdx).price, 0);
const deptCount = (cat) => ({
  priced: PRICED.filter((product) => product.category === cat).length,
  pending: PENDING.filter((entry) => entry.category === cat).length,
});
const normalize = (value) => value.toLocaleLowerCase('ru').replace(/ё/g, 'е');
const searchMatches = (query, withCode) => {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  return [...PRICED, ...PENDING].filter((entry) => words.every((word) => normalize(
    `${entry.title} ${withCode ? entry.code : ''} ${entry.description} ${CATEGORY_TITLES[entry.category]} ${entry.agingMonths ?? ''}`,
  ).includes(word)));
};
const digits = (value) => String(value).replace(/\D/g, '');
const lastAmount = (text) => {
  const groups = text.match(/\d[\d\s  ]*₽/g);
  if (!groups) throw new Error(`Денежная сумма не найдена в «${text}»`);
  return digits(groups[groups.length - 1]);
};
// Суммы в вёрстке разделены неразрывными пробелами и могут соседствовать со ставкой «₽/100 г».
async function expectAmount(locator, value) {
  await expect.poll(async () => {
    const text = (await locator.textContent()) || '';
    return text.includes('₽') ? lastAmount(text) : '';
  }).toBe(String(value));
}

// Артикулы механик: кусок с ценой за кг, фасовка с фиксированной ценой, аксессуар за штуку.
const CUT = 'nf-00000213';
const PACK = 'nf-00000229';
const EXTRA = 'nf-00000182';
const PENDING_CAT = 'chocolate';
const MAX_SAME_PACK = 20;
// Фасовка, у которой в прайсе задан объём вместо веса (weightG = 0): витрина
// обязана показывать подпись фасовки, а не «0 г за шт.».
const VOLUME = (() => {
  for (const product of PRICED) {
    const index = product.packs.findIndex((pack) => pack.weightG === 0);
    if (index !== -1) return { product, index, pack: product.packs[index] };
  }
  throw new Error('в каталоге не осталось фасовки без граммов — у гейта пропала опора');
})();

async function screenshot(page, info, name) {
  await page.screenshot({ path: path.join(shots, `${name}-${info.project.name}.png`), fullPage: false });
}
async function noOverflow(page) {
  const size = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, width: document.documentElement.scrollWidth }));
  expect(size.width).toBeLessThanOrEqual(size.viewport + 1);
}
// Ожидание гидратации перед клиентским кликом — в helpers.cjs (готовККлику).
async function openCatalog(page, surface) {
  if (surface === 'next') await page.goto('/catalog');
  else await page.goto(`${staticURL}/#catalog`);
  await expect(page.locator('.dept-tabs')).toBeVisible();
}
async function pickDept(page, surface, cat) {
  if (surface === 'next') await page.locator('.dept-tabs button').filter({ hasText: CATEGORY_TITLES[cat] }).click();
  else await page.locator(`#dept-tabs [data-dept="dept-${cat}"]`).click();
  await expect(page.locator(`#dept-${cat}`)).toBeVisible();
}
const cardsOf = (page) => page.locator('.dept-section article[data-product-id],.dept-section article[data-preview-id]');
async function fillSearch(page, surface, query) {
  if (surface === 'next') await page.getByRole('searchbox', { name: 'Поиск по всей лавке' }).fill(query);
  else await page.locator('#catalog-search').fill(query);
}

test.afterAll(() => {
  if (originalHash !== null) expect(crypto.createHash('sha256').update(fs.readFileSync(original)).digest('hex')).toBe(originalHash);
});

for (const surface of ['next', 'static']) {
  test(`${surface}: окно связи не навязывается и закрывается клавиатурой и снаружи`, async ({ page }, info) => {
    await page.goto(surface === 'next' ? '/' : `${staticURL}/`);
    const trigger = page.getByRole('button', { name: 'Написать нам', exact: true });
    const panel = page.getByRole('dialog', { name: 'Напишите нам', exact: true });
    await expect(trigger).toBeVisible();
    await expect(panel).toBeHidden();
    const before = await page.evaluate(() => ({ scroll: window.scrollY, overflow: document.body.style.overflow }));
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(panel).toBeVisible();
    await expect(page.getByRole('button', { name: 'Закрыть окно связи', exact: true })).toBeFocused();
    await expect(panel.locator('input,textarea,form')).toHaveCount(0);
    expect(await panel.getAttribute('aria-modal')).toBeNull();
    expect(await page.evaluate(() => ({ scroll: window.scrollY, overflow: document.body.style.overflow }))).toEqual(before);
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('link', { name: /Telegram/ })).toBeFocused();
    const ring = await panel.getByRole('link', { name: /Telegram/ }).evaluate(el => {
      const style = getComputedStyle(el);
      return { visible: el.matches(':focus-visible'), width: parseFloat(style.outlineWidth), style: style.outlineStyle };
    });
    expect(ring.visible).toBe(true);
    expect(ring.width).toBeGreaterThanOrEqual(2);
    expect(ring.style).toBe('solid');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await page.locator('.site-header').click({ position: { x: 2, y: 2 } });
    await expect(panel).toBeHidden();
    await trigger.click();
    await page.evaluate(() => document.fonts.ready);
    const scan = await new AxeBuilder({ page }).include('.contact-widget').analyze();
    expect(scan.violations).toEqual([]);
    await noOverflow(page);
    await screenshot(page, info, `contact-${surface}`);
    await page.getByRole('button', { name: 'Закрыть окно связи', exact: true }).click();
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    await page.locator('.footer-supplier').scrollIntoViewIfNeeded();
    await expect(trigger).toBeVisible();
    await expect(panel).toBeHidden();
  });

  test(`${surface}: окно связи ведёт в реальные контакты без отправки заявки`, async ({ page, context }) => {
    await context.route(/^https:\/\/(t\.me|wa\.me)\//, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Local contact test</title>' }));
    await page.goto(surface === 'next' ? '/' : `${staticURL}/`);
    const contacts = await page.locator('.footer-links a').evaluateAll(links => links.map(link => link.getAttribute('href')));
    await page.getByRole('button', { name: 'Написать нам', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'Напишите нам', exact: true });
    await expect(panel.getByRole('link')).toHaveCount(3);
    for (const link of await panel.getByRole('link').all()) {
      const href = await link.getAttribute('href');
      expect(contacts).toContain(href);
      if (href.startsWith('mailto:')) {
        await link.evaluate(el => el.addEventListener('click', event => event.preventDefault(), { once: true }));
        await link.click();
        expect(context.pages()).toHaveLength(1);
      } else {
        await expect(link).toHaveAttribute('target', '_blank');
        await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        const opened = page.waitForEvent('popup');
        await link.click();
        const popup = await opened;
        await popup.waitForLoadState('domcontentloaded');
        expect(popup.url()).toBe(href);
        expect(await popup.evaluate(() => window.opener)).toBeNull();
        await popup.close();
      }
    }
  });

  test(`${surface}: окно связи не перекрывает корзину и помещается на узком и коротком экране`, async ({ page }) => {
    for (const viewport of [{ width: 320, height: 480 }, { width: 640, height: 320 }]) {
      await page.setViewportSize(viewport);
      await page.goto(surface === 'next' ? '/' : `${staticURL}/`);
      const trigger = page.getByRole('button', { name: 'Написать нам', exact: true });
      await trigger.click();
      const panel = page.getByRole('dialog', { name: 'Напишите нам', exact: true });
      const rect = await panel.boundingBox();
      const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
      expect(rect.x).toBeGreaterThanOrEqual(12);
      expect(rect.x + rect.width).toBeLessThanOrEqual(clientWidth - 12 + 1);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.y + rect.height).toBeLessThanOrEqual(viewport.height);
      for (const control of await panel.locator('a,button').all()) {
        const size = await control.boundingBox();
        expect(size.height).toBeGreaterThanOrEqual(44);
        expect(size.width).toBeGreaterThanOrEqual(44);
      }
      if (surface === 'static') {
        const button = await trigger.boundingBox();
        const капсула = await page.locator('.mobile-bottom-bar').boundingBox();
        // При пустой корзине капсулы на экране нет, и накрывать панель нечему — но нижнюю
        // зону телефона панель всё равно не должна занимать.
        if (капсула) {
          expect(button.y + button.height, 'открытая панель ложится на капсулу корзины').toBeLessThanOrEqual(капсула.y);
        } else {
          expect(button.y + button.height, 'капсулы нет, а панель ушла в нижнюю зону экрана').toBeLessThanOrEqual(viewport.height - 14);
        }
      }
      const mail = panel.getByRole('link', { name: /Электронная почта/ });
      await mail.evaluate(el => el.addEventListener('click', event => event.preventDefault(), { once: true }));
      await mail.click();
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await expect(trigger).toBeFocused();
      await noOverflow(page);
    }
  });

  test(`${surface}: окно связи не мешает меню, историям и корзине`, async ({ page }) => {
    await page.goto(surface === 'next' ? '/' : `${staticURL}/`);
    const trigger = page.getByRole('button', { name: 'Написать нам', exact: true });
    const panel = page.getByRole('dialog', { name: 'Напишите нам', exact: true });
    await trigger.click();
    await page.getByRole('button', { name: 'Открыть меню', exact: true }).click();
    await expect(panel).toBeHidden();
    await expect(trigger).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeVisible();
    await trigger.click();
    const story = surface === 'static' ? page.locator('[data-story-idx="0"]') : page.getByRole('button', { name: /^Открыть историю:/ }).first();
    await story.focus();
    await page.keyboard.press('Enter');
    await expect(panel).toBeHidden();
    await expect(trigger).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeVisible();
    await trigger.click();
    if (surface === 'static') {
      await page.locator('#header-cart-btn').click();
      await expect(panel).toBeHidden();
      await expect(trigger).toBeHidden();
      await page.keyboard.press('Escape');
    } else {
      await page.locator('.cart-trigger').click();
      await expect(page).toHaveURL(/\/cart$/);
    }
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await noOverflow(page);
  });

  test(`${surface}: окно связи работает без JavaScript`, async ({ browser, baseURL, page }) => {
    const context = await browser.newContext({ baseURL, viewport: page.viewportSize(), javaScriptEnabled: false });
    try {
      const preview = await context.newPage();
      await preview.goto(surface === 'next' ? '/' : `${staticURL}/`);
      const trigger = preview.getByRole('button', { name: 'Написать нам', exact: true });
      const panel = preview.getByRole('dialog', { name: 'Напишите нам', exact: true });
      await expect(panel).toBeHidden();
      await trigger.click();
      await expect(panel).toBeVisible();
      await expect(panel.getByRole('link')).toHaveCount(3);
      await preview.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await expect(trigger).toBeFocused();
    } finally {
      await context.close();
    }
  });
}

test('обе витрины отдают прайс 0711 во всех отделах', async ({ page }, info) => {
  for (const surface of ['next', 'static']) {
    await openCatalog(page, surface);
    const tabs = surface === 'next' ? page.locator('.dept-tabs button') : page.locator('#dept-tabs [role="tab"]');
    expect(await tabs.count()).toBe(CATS.length);
    if (surface === 'next') await expect(page.locator('.catalog-stock')).toContainText(`С ценой: ${PRICED.length} · Уточняются: ${PENDING.length}`);
    else await expect(page.locator('#search-status')).toContainText(`${PRICED.length} с ценой · ${PENDING.length} уточняются`);
    for (const cat of CATS) {
      await pickDept(page, surface, cat);
      const expected = deptCount(cat);
      await expect(page.locator(`#dept-${cat} article[data-product-id]`)).toHaveCount(expected.priced);
      await expect(page.locator(`#dept-${cat} article[data-preview-id]`)).toHaveCount(expected.pending);
      const label = expected.priced && expected.pending ? `${expected.priced} с ценой · ${expected.pending} уточняются`
        : expected.priced ? `${expected.priced} с ценой` : `${expected.pending} уточняются`;
      if (surface === 'next') {
        expect(digits(await tabs.filter({ hasText: CATEGORY_TITLES[cat] }).locator('.dept-count').textContent())).toBe(String(expected.priced + expected.pending));
      } else {
        expect(await page.locator(`#dept-tabs [data-dept="dept-${cat}"] .dept-tab-count`).textContent()).toBe(label);
      }
      // Ни одна позиция без цены не показывает цену.
      if (expected.pending) {
        await expect(page.locator(`#dept-${cat} article[data-preview-id] .price-value`)).toHaveText(Array.from({ length: expected.pending }, () => '—'));
      }
      await noOverflow(page);
    }
    await screenshot(page, info, `catalog-${surface}`);
  }
});

test('обе витрины ищут по прайсу и честно сообщают о пустом результате', async ({ page }) => {
  for (const surface of ['next', 'static']) {
    await openCatalog(page, surface);
    await fillSearch(page, surface, 'Каламата');
    const expected = searchMatches('Каламата', true);
    expect(expected.length).toBeGreaterThan(0);
    await expect(cardsOf(page)).toHaveCount(expected.length);
    for (const entry of expected) {
      await expect(page.locator(`.dept-section article[data-product-id="${entry.id}"],.dept-section article[data-preview-id="${entry.id}"]`)).toHaveCount(1);
    }
    const coded = PRICED.find((entry) => entry.code);
    expect(coded).toBeTruthy();
    await fillSearch(page, surface, coded.code);
    await expect(cardsOf(page)).toHaveCount(searchMatches(coded.code, true).length);
    await fillSearch(page, surface, 'хамон несуществующий');
    await expect(cardsOf(page)).toHaveCount(0);
    if (surface === 'next') {
      await expect(page.locator('.catalog-hint')).toContainText('найдено: 0');
      await expect(page.locator('.cart-empty-state')).toContainText('Не нашлось подходящих товаров');
      await page.getByRole('button', { name: 'Очистить поиск' }).click();
    } else {
      await expect(page.locator('#search-status')).toContainText('Попробуйте другое название');
      await page.locator('#clear-search-btn').click();
    }
    await pickDept(page, surface, 'piece');
    await expect(page.locator('#dept-piece article[data-product-id]')).toHaveCount(deptCount('piece').priced);
  }
});

test('отрез под заказ: 50–2 000 г и ставка из прайса на обеих витринах', async ({ page }) => {
  await page.goto(`/product/${CUT}`);
  await expect(page.locator('.option-static', { hasText: 'Отрез под заказ' })).toBeVisible();
  await expect(page.locator('.option-chip')).toHaveCount(0);
  await expectAmount(page.locator('.rate-per-100'), Math.round(rateOf(CUT) / 10));
  const weight = page.getByLabel('Желаемый вес отреза, г');
  const add = page.getByRole('button', { name: /В корзину/ });
  for (const grams of [300, 500, 50, 2000]) {
    await weight.fill(String(grams));
    await expectAmount(page.locator('.price-value'), cutPrice(CUT, grams));
    await expect(add).toBeEnabled();
  }
  for (const invalid of ['49', '2001', '300.5', '']) {
    await weight.fill(invalid);
    await expect(add).toBeDisabled();
    await expect(page.locator('.price-value')).toHaveText('—');
  }
  await weight.fill('400');
  await готовККлику(add, 'отрез под заказ');
  await add.click();
  await page.goto('/cart');
  await expect(page.locator('.cart-item-row')).toHaveCount(1);
  await expectAmount(page.locator('.cart-item-price strong'), cutPrice(CUT, 400));
  await expect(page.locator('[data-cart-badge]')).toHaveText('1');

  await page.goto(`${staticURL}/#dept-piece`);
  const card = page.locator(`.product-card[data-product-id="${CUT}"]`);
  await expect(card.locator('.option-static', { hasText: 'Отрез под заказ' })).toBeVisible();
  await expect(card.locator('.option-chip')).toHaveCount(0);
  await card.locator(`#custom-weight-${CUT}`).fill('');
  await expect(card.locator('.price-value')).toHaveText('—');
  await expect(card.locator('.add-btn')).toBeDisabled();
  await card.locator(`#custom-weight-${CUT}`).fill('400');
  await expectAmount(card.locator('.price-value'), cutPrice(CUT, 400));
  await card.locator(`#custom-weight-${CUT}`).fill('2001');
  await expect(card.locator('.add-btn')).toBeDisabled();
  await card.locator(`#custom-weight-${CUT}`).fill('500');
  await expectAmount(card.locator('.price-value'), cutPrice(CUT, 500));
});

test('фасовка, ставка за 100 г и аксессуары за штуку', async ({ page }) => {
  const pack = packOf(PACK);
  await page.goto(`/product/${PACK}`);
  await expectAmount(page.locator('.price-value'), pack.price);
  await expectAmount(page.locator('.rate-per-100'), per100(PACK));
  const add = page.getByRole('button', { name: /В корзину/ });
  await готовККлику(add, 'фасовка на странице товара');
  await add.click(); await add.click(); await add.click();
  await expect(page.locator('[data-cart-badge]')).toHaveText('3');
  await page.goto('/cart');
  const quantity = page.getByLabel('Количество', { exact: true });
  await expect(quantity).toHaveValue('3');
  await page.getByRole('button', { name: /Уменьшить количество/ }).click();
  await expect(quantity).toHaveValue('2');
  await expect(page.locator('[data-cart-badge]')).toHaveText('2');
  await expectAmount(page.locator('.cart-item-price strong'), pack.price * 2);

  const extra = packOf(EXTRA);
  await page.goto(`/product/${EXTRA}`);
  await expectAmount(page.locator('.price-value'), extra.price);
  await expect(page.locator('.rate-per-100')).toHaveCount(0);

  await page.goto(`${staticURL}/#dept-olives`);
  const staticCard = page.locator(`.product-card[data-product-id="${PACK}"]`);
  await expectAmount(staticCard.locator('.price-value'), pack.price);
  await expectAmount(staticCard.locator('.rate-per-100'), per100(PACK));
  await page.locator('#dept-tabs [data-dept="dept-extras"]').click();
  await expectAmount(page.locator(`.product-card[data-product-id="${EXTRA}"] .price-value`), extra.price);
  await expect(page.locator(`.product-card[data-product-id="${EXTRA}"] .rate-per-100`)).toHaveCount(0);
});

test('лимит 20 одинаковых упаковок и атомарное добавление набора', async ({ page }, info) => {
  expect(KITS.evening.items.some((item) => item.productId === PACK)).toBe(true);

  await page.goto(`/product/${PACK}`);
  await добавитьВКорзину(page);
  await page.goto('/cart');
  await page.getByLabel('Количество', { exact: true }).fill(String(MAX_SAME_PACK));
  await expect(page.locator('[data-cart-badge]')).toHaveText(String(MAX_SAME_PACK));
  await page.goto('/#scenarios');
  const card = page.locator('.scenario-card').filter({ hasText: KITS.evening.title });
  const addKit = card.getByRole('button', { name: 'Добавить весь набор', exact: true });
  await готовККлику(addKit, 'набор на панели подборок');
  await addKit.click();
  await expect(card.getByRole('status')).toContainText('Набор не добавлен');
  await expect(page.locator('[data-cart-badge]')).toHaveText(String(MAX_SAME_PACK));
  await page.goto('/cart');
  await expect(page.locator('.cart-item-row')).toHaveCount(1);
  await expect(page.locator('.cart-item-note').filter({ hasText: 'До 20 одинаковых упаковок' })).toBeVisible();
  await screenshot(page, info, 'cart-limit');

  await page.goto(`${staticURL}/#dept-olives`);
  const addButton = page.locator(`[data-action="add-to-cart"][data-product-id="${PACK}"]`);
  for (let index = 0; index < MAX_SAME_PACK; index++) await addButton.click();
  await expect(page.locator('#header-cart-count')).toHaveText(String(MAX_SAME_PACK));
  await page.locator('.site-tabs [data-tab="scenarios"]').click();
  const staticCard = page.locator('.scenario-card[data-set-id="evening"]');
  await staticCard.locator('[data-action="add-set"]').click();
  await expect(staticCard.locator('.card-feedback')).toContainText(String(MAX_SAME_PACK));
  await expect(page.locator('#header-cart-count')).toHaveText(String(MAX_SAME_PACK));
  await page.locator('#header-cart-btn').click();
  await expect(page.locator('.cart-item-row')).toHaveCount(1);
  await expect(page.locator('.cart-quantity-note')).toHaveText('До 20 одинаковых упаковок');
  await expect(page.locator('[data-quantity-uid][data-delta="1"]')).toBeDisabled();
});

test('оформление проверяет поля и выполняет демо-оплату', async ({ page }, info) => {
  await page.goto(`/product/${PACK}`);
  await добавитьВКорзину(page);
  await page.goto('/cart');
  const submit = page.getByRole('button', { name: 'Оформить демо-заказ', exact: true });
  await expect(submit).toBeEnabled();
  await готовККлику(submit, 'оформление демо-заказа');
  await submit.click();
  await expect(page.locator('#checkout-name')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Ваше имя', { exact: true }).fill('Локальный тест');
  await page.getByLabel('Телефон', { exact: true }).fill('+79991234567');
  await page.locator('#checkout-consent').check();
  await expectAmount(page.locator('.cart-total-sum'), packOf(PACK).price);
  await screenshot(page, info, 'cart');
  await submit.click();
  await expect(page).toHaveURL(/\/order\/NH-[A-F0-9]+$/);
  await expect(page.getByRole('heading', { name: /Заказ №/ })).toBeVisible();
  const payment = page.getByRole('button', { name: /демо-оплат|Оплатить.*демо/i });
  await expect(payment).toBeVisible();
  await payment.click();
  await expect(page.getByRole('heading', { name: 'Демо-оплата подтверждена', exact: true })).toBeVisible();
  await expect(page.locator('[data-cart-badge]')).toHaveText('0');
  await noOverflow(page);
});

test('тройной синхронный клик отправляет один запрос заказа', async ({ page }) => {
  await page.goto(`/product/${PACK}`);
  await добавитьВКорзину(page);
  await page.goto('/cart');
  await page.getByLabel('Ваше имя', { exact: true }).fill('Локальный тест');
  await page.getByLabel('Телефон', { exact: true }).fill('+79991234567');
  await page.locator('#checkout-consent').check();
  const submit = page.getByRole('button', { name: 'Оформить демо-заказ', exact: true });
  await готовККлику(submit, 'тройной клик по оформлению');
  let posts = 0;
  await page.route('**/api/orders', async (route) => {
    posts += 1;
    await route.continue();
  });
  const navigation = page.waitForURL(/\/order\/NH-[A-F0-9]+$/);
  await submit.evaluate((element) => { element.click(); element.click(); element.click(); });
  await navigation;
  await page.unroute('**/api/orders');
  assert.equal(posts, 1, 'окно между проверкой ref и асинхронным digest пропустило повторные POST');
});

test('две вкладки оформляют один и тот же заказ по общему idempotency-key', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'desktop', 'серверная идемпотентность не зависит от viewport');
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': '203.0.113.240' });
  await page.goto(`/product/${PACK}`);
  await добавитьВКорзину(page);
  const second = await context.newPage();
  await second.goto('/cart');
  await page.goto('/cart');
  for (const tab of [page, second]) {
    await tab.getByLabel('Ваше имя', { exact: true }).fill('Локальный тест');
    await tab.getByLabel('Телефон', { exact: true }).fill('+79991234567');
    await tab.locator('#checkout-consent').check();
  }
  const firstSubmit = page.getByRole('button', { name: 'Оформить демо-заказ', exact: true });
  const secondSubmit = second.getByRole('button', { name: 'Оформить демо-заказ', exact: true });
  await готовККлику(firstSubmit, 'первая вкладка');
  await готовККлику(secondSubmit, 'вторая вкладка');
  let releaseOrders;
  let arrived = 0;
  const bothArrived = new Promise((resolve) => { releaseOrders = resolve; });
  await context.route('**/api/orders', async (route) => {
    arrived += 1;
    if (arrived === 2) releaseOrders();
    await bothArrived;
    await route.continue();
  });
  const firstNavigation = page.waitForURL(/\/order\/NH-[A-F0-9]+$/);
  const secondNavigation = second.waitForURL(/\/order\/NH-[A-F0-9]+$/);
  await Promise.all([firstSubmit.evaluate((element) => element.click()), secondSubmit.evaluate((element) => element.click())]);
  await Promise.all([firstNavigation, secondNavigation]);
  await context.unroute('**/api/orders');
  assert.equal(new URL(page.url()).pathname, new URL(second.url()).pathname);
  await second.close();
});

test('очистка корзины возвращает фокус на ссылку каталога', async ({ page }) => {
  await page.goto(`/product/${PACK}`);
  await добавитьВКорзину(page);
  await page.goto('/cart');
  await page.getByRole('button', { name: 'Очистить корзину', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Корзина пока пуста' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Выбрать деликатесы' })).toBeFocused();
});

test('зависший расчёт корзины получает таймаут и кнопку повтора', async ({ page }) => {
  await page.clock.install();
  await page.goto(`/product/${PACK}`);
  await добавитьВКорзину(page);
  await page.route('**/api/cart', () => {});
  await page.goto('/cart');
  await expect(page.getByText('Проверяем доступность и цены…')).toBeVisible();
  await page.clock.fastForward(13000);
  await expect(page.locator('.form-status-box.error').filter({ hasText: 'Расчёт не ответил за 12 секунд' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Повторить расчёт' })).toBeVisible();
});

test('сбой настроенной 1С объясняет резервные цены и запрещает оформление', async ({ page }) => {
  await page.goto(`/product/${PACK}`);
  await добавитьВКорзину(page);
  await page.route('**/api/cart', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.quote.catalogOrderBlocked = true;
    body.quote.demo = false;
    await route.fulfill({ response, json: body });
  });
  await page.goto('/cart');
  await expect(page.getByText(/Оформление временно недоступно.*1С/)).toBeVisible();
  await expect(page.locator('.checkout-form button[type="submit"]')).toBeDisabled();
});

test('фоновое обновление админки не блокирует ввод веса', async ({ page, request }) => {
  const order = await createOrder(request, [{ productId: CUT, kind: 'custom', weightG: 300 }], 'cdek');
  await page.clock.install();
  await loginAdmin(page);
  const card = page.locator('.admin-order-card').filter({ hasText: order.orderId });
  const weight = card.getByLabel(/Фактический вес:/);
  await weight.fill('400');
  await page.clock.fastForward(21000);
  await expect(weight).toBeEnabled();
  await expect(weight).toHaveValue('400');
});

test('демо-предпросмотр не сохраняет контакты в localStorage', async ({ page }) => {
  await page.goto(`${staticURL}/`);
  await page.locator('#dept-tabs [data-dept="dept-olives"]').click();
  await page.locator(`[data-action="add-to-cart"][data-product-id="${PACK}"]`).click();
  await открытьСтатичнуюКорзину(page);
  await page.getByRole('radio', { name: /Самовывоз/ }).check();
  await page.locator('#customer-name').fill('Тестовый покупатель');
  await page.locator('#customer-phone').fill('+79991234567');
  await page.locator('#submit-order-btn').click();
  await expect(page.locator('#cart-sheet')).toContainText('Демо-предпросмотр готов');
  const stored = await page.evaluate(() => ({ customer: localStorage.getItem('nh_customer_v1'), cart: JSON.parse(localStorage.getItem('nh_cart_v1') || '[]') }));
  assert.deepEqual(stored, { customer: null, cart: [] });
});

test('объёмная фасовка без граммов: ноль не печатается в корзине, заказе и админке', async ({ page, request }, info) => {
  await page.goto(`/product/${VOLUME.product.id}`);
  await добавитьВКорзину(page, 'фасовка без граммов');
  await page.goto('/cart');
  const row = page.locator('.cart-item-row').first();
  await expect(page.locator('.cart-item-row')).toHaveCount(1);
  await expect(row).toContainText(VOLUME.pack.label);
  expect(await row.innerText()).not.toMatch(/0[\u00a0 ]г/);

  const order = await createOrder(request, [{ productId: VOLUME.product.id, kind: 'pack', packIdx: VOLUME.index, qty: 2 }]);
  await page.goto(`/order/${order.orderId}?token=${order.accessToken}`);
  await expect(page.locator('.cart-item-row')).toHaveCount(1);
  await expect(page.locator('.cart-item-row').first()).toContainText(/2[\u00a0 ]шт\./);
  expect(await page.locator('.cart-items').innerText()).not.toMatch(/0[\u00a0 ]г/);

  await loginAdmin(page);
  const card = page.locator('.admin-order-card').filter({ hasText: order.orderId });
  await expect(card).toBeVisible();
  expect(await card.innerText()).not.toMatch(/0[\u00a0 ]г/);
  await screenshot(page, info, 'cart-volume-pack');

  await page.goto(`${staticURL}/#dept-${VOLUME.product.category}`);
  await page.locator(`[data-action="add-to-cart"][data-product-id="${VOLUME.product.id}"]`).click();
  await открытьСтатичнуюКорзину(page);
  await expect(page.locator('.cart-item-row')).toHaveCount(1);
  expect(await page.locator('.cart-item-row').first().innerText()).not.toMatch(/0[\u00a0 ]г/);
});

test('корзина второй вкладки дополняется и очищается без перезагрузки', async ({ page }, info) => {
  await page.goto('/cart');
  await expect(page.locator('[data-cart-badge]')).toHaveText('0');
  // Вторая вкладка открывается до добавления: проверяется именно слушатель storage,
  // а не обычная загрузка страницы с уже сохранённой корзиной.
  const second = await page.context().newPage();
  await second.goto('/cart');
  await expect(second.locator('[data-cart-badge]')).toHaveText('0');

  await page.goto(`/product/${PACK}`);
  await добавитьВКорзину(page);
  await expect(page.locator('[data-cart-badge]')).toHaveText('1');
  await expect(second.locator('[data-cart-badge]')).toHaveText('1');
  await expect(second.locator('.cart-item-row')).toHaveCount(1);
  await expect(second.locator('.cart-item-row').first()).toContainText(packOf(PACK).label);

  await second.locator('.cart-item-row .cart-remove-btn').click();
  await expect(page.locator('[data-cart-badge]')).toHaveText('0');
  await expect(page.locator('.cart-item-row')).toHaveCount(0);
  await screenshot(page, info, 'cart-second-tab');
  await second.close();
});

test('админ подтверждает вес и согласованную доставку; чужой заказ закрыт', async ({ page, request, browser, baseURL }, info) => {
  const items = [{ productId: CUT, kind: 'custom', weightG: 300 }, { productId: PACK, kind: 'pack', qty: 1 }];
  const order = await createOrder(request, items, 'cdek');
  const guest = await requestFactory.newContext({ baseURL });
  expect((await guest.get(`/api/orders/${order.orderId}`)).status()).toBe(404);
  const privateContext = await browser.newContext({ baseURL });
  const privatePage = await privateContext.newPage();
  const response = await privatePage.goto(`/order/${order.orderId}`);
  // PPR может отдать streamed notFound со статусом 200; приватность доказывает
  // отсутствие заказа и его ID в DOM, а не код ответа каркаса страницы.
  expect([200, 404]).toContain(response?.status());
  await expect(privatePage.getByRole('heading', { name: 'Страница не найдена' })).toBeVisible();
  await expect(privatePage.locator('body')).not.toContainText(order.orderId);
  await privateContext.close();
  await guest.dispose();

  await loginAdmin(page);
  const card = page.locator('.admin-order-card').filter({ hasText: order.orderId });
  await expect(card).toBeVisible();
  const confirmedWeight = 400;
  await card.getByLabel(/Фактический вес:/).fill(String(confirmedWeight));
  await card.getByLabel(/Согласованная стоимость доставки/).fill('200');
  await card.getByRole('button', { name: 'Подтвердить все веса и доставку', exact: true }).click();
  await expect(card).toContainText('Ожидает оплаты');

  const expectedTotal = cutPrice(CUT, confirmedWeight) + packOf(PACK).price + 200;
  const body = await (await request.get(`/api/orders/${order.orderId}?token=${order.accessToken}`)).json();
  expect(body.delivery.cost).toBe(200);
  expect(body.itemsSum).toBe(cutPrice(CUT, confirmedWeight) + packOf(PACK).price);
  expect(body.total).toBe(expectedTotal);
  const cutItem = body.items.find((item) => item.requiresWeightCheck);
  expect(cutItem.weightG).toBe(confirmedWeight);
  expect(cutItem.price).toBe(cutPrice(CUT, confirmedWeight));
  expect(cutItem.label).not.toContain('~');
  await page.goto(`/order/${order.orderId}?token=${order.accessToken}`);
  await expectAmount(page.locator('.cart-total-sum'), expectedTotal);
  await screenshot(page, info, 'admin');
  await noOverflow(page);
});

test('оплата при получении подтверждается без банковской ссылки и отмечается в лавке', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'desktop', 'банковская ссылка не создаётся в демо; API покрывает остальные профили');
  const items = [{ productId: CUT, kind: 'custom', weightG: 300 }, { productId: PACK, kind: 'pack', qty: 1 }];
  const order = await createOrder(request, items, 'pickup', 'pay_on_pickup');
  expect(order.status).toBe('awaiting_confirmation');
  expect(order.paymentMethod).toBe('pay_on_pickup');
  expect(order.paymentUrl).toBeNull();

  await loginAdmin(page);
  const card = page.locator('.admin-order-card').filter({ hasText: order.orderId });
  await expect(card).toBeVisible();
  const confirmedWeight = 400;
  await card.getByLabel(/Фактический вес:/).fill(String(confirmedWeight));
  await card.getByRole('button', { name: 'Подтвердить все веса и доставку', exact: true }).click();
  await expect(card).toContainText('Все веса и доставка подтверждены. Заказ готов к оплате при получении.');
  await expect(card).toContainText('Банковская ссылка не требуется.');
  await expect(card.getByRole('button', { name: 'Повторить создание оплаты', exact: true })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Закрывающий чек ФФД 1.2', exact: true })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Возврат в Т-Банке', exact: true })).toHaveCount(0);

  const confirmed = await (await request.get(`/api/orders/${order.orderId}?token=${order.accessToken}`)).json();
  expect(confirmed.status).toBe('awaiting_payment');
  expect(confirmed.total).toBe(cutPrice(CUT, confirmedWeight) + packOf(PACK).price);
  await page.goto(`/order/${order.orderId}?token=${order.accessToken}`);
  await expect(page.getByText('Оплата при получении в лавке на Сытном рынке', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: /демо-оплат|Оплатить.*демо/i })).toHaveCount(0);

  await page.goto('/admin');
  const paidCard = page.locator('.admin-order-card').filter({ hasText: order.orderId });
  await paidCard.getByRole('button', { name: 'Оплачен при получении', exact: true }).click();
  await expect(paidCard).toContainText('Оплата при получении отмечена.');
  await expect(paidCard).toContainText('Оплачен');
  await expect(paidCard.getByRole('button', { name: 'Возврат в Т-Банке', exact: true })).toHaveCount(0);
  await paidCard.getByRole('button', { name: 'Отметить выполненным', exact: true }).click();
  await expect(paidCard).toContainText('Выполнен');
  await page.goto(`/order/${order.orderId}?token=${order.accessToken}`);
  await expect(page.getByRole('heading', { name: 'Заказ выполнен', exact: true })).toBeVisible();
});

test('админка требует ручную сверку перед повтором возврата и закрывающего чека', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'desktop', 'диалоги аварийного повтора проверяются в одном профиле');
  const order = await createOrder(request, [{ productId: PACK, kind: 'pack', qty: 1 }]);
  const paid = await request.post(`/api/orders/${order.orderId}`, { data: { action: 'demo-pay', token: order.accessToken } });
  expect(paid.status()).toBe(200);
  let reviewKind = 'refund';
  await page.route('**/api/orders', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const data = await response.json();
    const target = data.orders.find((entry) => entry.id === order.orderId);
    target.demo = false;
    target.status = 'paid';
    target.paymentMethod = 'card';
    target.paymentId = 'PAY-REVIEW';
    target.paidPaymentId = 'PAY-REVIEW';
    target.paymentIds = ['PAY-REVIEW'];
    target.paymentUrl = 'https://payment.example.test/session';
    target.paymentOperation = {
      id: reviewKind === 'refund' ? '11111111-1111-4111-8111-111111111111' : '22222222-2222-4222-8222-222222222222',
      kind: reviewKind, state: 'needs_attention', startedAt: new Date(Date.now() - 180000).toISOString(),
      finishedAt: new Date().toISOString(), attempt: 1, error: 'test_connection_lost',
    };
    await route.fulfill({ response, json: data });
  });
  const patches = [];
  await page.route('**/api/orders/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    patches.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: 'Результат предыдущего возврата не подтверждён.' } });
  });
  await loginAdmin(page);
  const card = page.locator('.admin-order-card').filter({ hasText: order.orderId });
  const retryRefund = card.getByRole('button', { name: 'Проверить и повторить возврат', exact: true });
  await expect(card).toContainText('Результат возврата не подтверждён. Проверьте кабинет Т-Банка');
  await expect(retryRefund).toBeVisible();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('Повторить только если деньги не возвращены?');
    await dialog.dismiss();
  });
  await retryRefund.click();
  expect(patches).toEqual([]);

  page.once('dialog', async (dialog) => dialog.accept());
  await retryRefund.click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toEqual({ action: 'refund-payment', retryConfirmed: true });

  reviewKind = 'closing_receipt';
  await page.getByRole('button', { name: 'Обновить заказы', exact: true }).click();
  const retryReceipt = card.getByRole('button', { name: 'Проверить и повторить чек', exact: true });
  await expect(card).toContainText('Результат отправки закрывающего чека не подтверждён.');
  await expect(retryReceipt).toBeVisible();
  await expect(card.getByRole('button', { name: 'Проверить и повторить возврат', exact: true })).toHaveCount(0);

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('Повторить только если чека там нет?');
    await dialog.dismiss();
  });
  await retryReceipt.click();
  expect(patches).toHaveLength(1);

  page.once('dialog', async (dialog) => dialog.accept());
  await retryReceipt.click();
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toEqual({ action: 'closing-receipt', retryConfirmed: true });
});

test('ошибка входа в админку возвращает фокус в поле пароля', async ({ page }) => {
  // На время запроса поле отключено, поэтому focus() из обработчика молча не работал:
  // возврат фокуса должен происходить после снятия aria-busy.
  await page.goto('/admin');
  await page.getByLabel('Пароль администратора').fill('совсем-неверный-пароль');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.locator('#admin-password-error')).toHaveText('Неверный пароль');
  await expect(page.locator('#admin-pass')).toBeFocused();
  await page.getByLabel('Пароль администратора').fill('');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.locator('#admin-password-error')).toHaveText('Введите пароль администратора.');
  await expect(page.locator('#admin-pass')).toBeFocused();
});

// Открытая панель заказов обязана замечать новый заказ сама (находка №5): заказ,
// который виден только после нажатия «Обновить заказы», — это потерянная оплата.
// Событие visibilitychange здесь — единственный способ проверить немедленную
// перезагрузку без ожидания таймера: в headless Chrome фон вкладок не скрывается,
// поэтому state остаётся «visible» и обработчик обязан сработать.
test('возврат на вкладку админки подтягивает заказы без ожидания таймера', async ({ page, request }) => {
  await loginAdmin(page);
  const before = await page.locator('.admin-order-card').count();
  const order = await createOrder(request, [{ productId: PACK, kind: 'pack', qty: 1 }]);
  await expect(page.locator('.admin-order-card').filter({ hasText: order.orderId })).toHaveCount(0, 'панель уже видела заказ до всякого события');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('.admin-order-card').filter({ hasText: order.orderId })).toBeVisible();
  await expect(page.locator('.admin-order-card')).toHaveCount(before + 1);
});

// Тот же обещанный срок живёт в таймере: 20 с между опросами. Реальное ожидание
// остаётся в одном проекте — в трёх подряд тест стоил бы минуту машинного времени.
test('открытая админка принимает новый заказ на тике таймера, никто ничего не нажимает', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'desktop', 'ожидание реального тика таймера проверяется один раз');
  test.setTimeout(90000);
  await loginAdmin(page);
  const refresh = page.getByRole('button', { name: /Обновить заказы/ });
  await expect(refresh).toBeVisible();
  const order = await createOrder(request, [{ productId: PACK, kind: 'pack', qty: 1 }]);
  await expect(page.locator('.admin-order-card').filter({ hasText: order.orderId }),
    'заказ не появился за два интервала опроса, хотя никто не нажимал обновление').toBeVisible({ timeout: 45000 });
});

test('якорь отдела приземляется ниже липких полос, а не под шапку', async ({ page }) => {
  // Переход по #dept-* обязан показать заголовок отдела: без scroll-margin-top раздел
  // вставал нулевой координатой под липкой шапкой, и покупатель видел логотип вместо отдела.
  const hits = () => {
    const title = document.querySelector('.dept-section .dept-title');
    if (!title) return null;
    const r = title.getBoundingClientRect();
    const hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
    return { y: Math.round(r.top), перекрыт: Boolean(hit) && !title.contains(hit), под: hit ? String(hit.className || hit.tagName) : '' };
  };
  for (const [метка, url] of [
    ['Pages /#dept-cheese', `${staticURL}/index.html#dept-cheese`],
    ['Next /catalog#dept-cheese', '/catalog?category=cheese#dept-cheese'],
    ['Next /#dept-piece', '/#dept-piece'],
  ]) {
    // Оба профиля прокрутки: весь набор крутится под reduce, поэтому плавную ветку —
    // она же более длинная и более склонная приземлиться под шапку — надо мерить отдельно.
    for (const профиль of ['reduce', 'no-preference']) {
      await page.emulateMedia({ reducedMotion: профиль === 'reduce' ? 'reduce' : 'no-preference' });
      await page.goto(url);
      let замер;
      await expect.poll(async () => {
        замер = await page.evaluate(hits);
        return замер && !замер.перекрыт;
      }, { message: `${метка} (${профиль}): заголовок отдела под липкой полосой`, timeout: 6000 }).toBe(true);
      expect(замер.y, `${метка} (${профиль}): прокрутка к отделу не сработала вовсе`).toBeGreaterThanOrEqual(0);
    }
  }
});

test('капсула корзины скрыта, пока корзина пуста, и появляется с первой позицией', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'капсула существует только в телефонной вёрстке');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${staticURL}/index.html`);
  const капсула = page.locator('.mobile-bottom-bar');
  await expect(капсула, 'при пустой корзине на экране осталась тёмная плашка «Пока пусто»').toBeHidden();
  // Стартовое состояние обязано быть скрытым в самой разметке: до первого updateCartUI
  // плашка мигнула бы на первом кадре.
  expect(await page.evaluate(() => document.querySelector('.mobile-bottom-bar').hasAttribute('hidden')),
    'разметка стартует с видимой капсулой').toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.mobile-bottom-bar')).display),
    'скрытая капсула не display:none: глобальный сброс [hidden] потерялся и проиграл display:flex').toBe('none');

  await page.locator('.add-btn:not([disabled])').first().tap();
  await expect(капсула, 'первая позиция не показала капсулу').toBeVisible();
  expect(await page.evaluate(() => ({
    скрыта: document.querySelector('.mobile-bottom-bar').hidden,
    счётчик: document.getElementById('header-cart-count').textContent.trim(),
    сумма: document.getElementById('mobile-bar-summary').textContent.trim(),
  })), 'капсула показалась без суммы или счётчик разошёлся').toMatchObject({ скрыта: false, счётчик: '1', сумма: /^1 поз\. ·/ });

  // Обратно тоже через живой UI: удаление последней позиции обязано убрать капсулу с экрана.
  await page.locator('#mobile-cart-btn').tap();
  await expect(page.locator('#cart-sheet')).toBeVisible();
  await page.locator('.cart-item-row .cart-remove-btn').first().click();
  await expect(капсула, 'корзина пуста, а капсула висит на экране').toBeHidden();
});

test('капсула корзины не двигается, когда листают страницу', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'капсула существует только в телефонной вёрстке');
  // iPhone Safari сворачивает свою нижнюю панель при прокрутке. Как только зазоры считались
  // от env(safe-area-inset-bottom), плашка подпрыгивала на глазах именно в этот момент.
  // Здесь меряем живой DOM: отрыв от краёв, высота и скругление не должны меняться от
  // прокрутки, а константа обязана разворачиваться в реальную занимаемую зону.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${staticURL}/index.html`);
  await page.locator('.add-btn:not([disabled])').first().tap();
  await page.waitForSelector('.mobile-bottom-bar:not([hidden])');
  const геометрия = () => page.evaluate(() => {
    const bar = document.querySelector('.mobile-bottom-bar');
    const rect = bar.getBoundingClientRect();
    const ст = getComputedStyle(bar);
    const кнопка = document.getElementById('mobile-cart-btn').getBoundingClientRect();
    const корень = getComputedStyle(document.documentElement);
    return {
      высота: Math.round(rect.height),
      отрыв: Math.round(window.innerHeight - rect.bottom),
      // clientWidth, а не innerWidth: на профилях с классическим скроллбаром
      // scrollbar-gutter отъедает пиксели, и правый отрыв мерился бы больше левого.
      слева: Math.round(rect.left),
      справа: Math.round(document.documentElement.clientWidth - rect.right),
      отступСнизу: ст.paddingBottom,
      скругление: ст.borderRadius,
      скруглениеТокена: корень.getPropertyValue('--radius').trim(),
      теньИзТокена: (корень.getPropertyValue('--lift-shadow').trim().match(/rgba?\([^)]*\)/) || [])[0],
      тень: ст.boxShadow,
      доКнопки: Math.round(rect.bottom - кнопка.bottom),
      константа: Math.round(parseFloat(корень.getPropertyValue('--mobile-bar-h'))),
      доКонтакта: Math.round(rect.top - document.querySelector('.contact-trigger').getBoundingClientRect().bottom),
    };
  });
  const до = await геометрия();
  expect(до.отрыв, 'капсула приклеена к нижнему краю вьюпорта — отрыва от экрана нет').toBe(14);
  expect(до.слева, 'капсула не отпущена от левого края').toBe(16);
  expect(до.справа, 'капсула не отпущена от правого края').toBe(16);
  expect(до.отступСнизу, 'у капсулы поехал внутренний отступ').toBe('10px');
  expect(до.скругление, 'скругление капсулы не из шкалы токенов').toBe(до.скруглениеТокена);
  expect(до.тень, 'у капсулы нет тени из var(--lift-shadow)').toContain(до.теньИзТокена);
  expect(до.доКнопки, 'кнопка утоплена в нижний край капсулы').toBeGreaterThanOrEqual(10);
  expect(до.высота + до.отрыв, 'зона, которую капсула занимает над нижним краем, разошлась с константой').toBe(до.константа);
  expect(до.доКонтакта, 'зазор между капсулой и кнопкой «Написать нам» стал другой').toBe(15);
  expect(await page.evaluate(() => getComputedStyle(document.body).paddingBottom),
    'документ не резервирует место под капсулу').toBe(`${до.константа + 8}px`);
  const цель = await page.evaluate(() => Math.round(document.body.scrollHeight / 2));
  await page.evaluate((позиция) => window.scrollTo({ top: позиция, behavior: 'instant' }), цель);
  // Ждём самого скролла, а не времени: «прокрутка меняет геометрию» обязана сниматься уже
  // после сдвига, иначе тест проходил бы и на не совершившейся прокрутке.
  await page.waitForFunction((позиция) => Math.round(window.scrollY) === позиция, цель);
  expect(await геометрия(), 'прокрутка меняет геометрию капсулы').toEqual(до);
});

test('капсула сохраняет одну высоту и целую сумму на любой телефонной ширине', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'капсула существует только в телефонной вёрстке');
  // Резерв под капсулу — одна константа на все телефоны, поэтому высота капсулы обязана быть
  // одинаковой и на 320 px, и на 430 px, и при максимально возможной клиентской корзине.
  // Перенос строки или обрезка суммы здесь не косметика: перенос ломает резерв (капсула ляжет
  // на контент), обрезка прячет старшую цифру чека. Наполнение — штатными кликами по витрине,
  // иначе проверка висела бы на синтетике, которая не двигает связанные элементы.
  const высоты = [];
  for (const ширина of [320, 360, 390, 430]) {
    await page.setViewportSize({ width: ширина, height: ширина === 320 ? 568 : 800 });
    await page.goto(`${staticURL}/index.html`);
    await page.evaluate(() => {
      for (const карточка of Array.from(document.querySelectorAll('.product-card[data-product-id]'))) {
        const поле = карточка.querySelector('[data-action="custom-weight"]');
        if (поле) {
          поле.value = поле.max;
          поле.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const наборы = Array.from(карточка.querySelectorAll('[data-action="select-option"]'));
        for (const набор of (наборы.length ? наборы : [null])) {
          if (набор) набор.click();
          const кнопка = карточка.querySelector('.add-btn');
          if (!кнопка || кнопка.disabled) continue;
          for (let i = 0; i < 20; i++) кнопка.click();
        }
      }
    });
    // Ждём состояния, а не времени: капсула появляется только когда корзина непуста, и строка
    // суммы обязана пересчитаться. Оливка летит в body и в макет капсулы не попадает, поэтому
    // двух кадров на отрисовку достаточно — прежные 1600 мс здесь были магией, а не условием.
    await page.waitForFunction(() => {
      const капсула = document.querySelector('.mobile-bottom-bar');
      const строка = document.getElementById('mobile-bar-summary');
      return !!капсула && !капсула.hidden && /поз\./.test(строка.textContent);
    });
    await page.evaluate(() => new Promise((готов) => requestAnimationFrame(() => requestAnimationFrame(готов))));
    const замер = await page.evaluate(() => {
      const капсула = document.querySelector('.mobile-bottom-bar');
      const rect = капсула.getBoundingClientRect();
      const строки = (эл) => {
        const д = document.createRange();
        д.selectNodeContents(эл);
        // Range отдаёт по прямоугольнику на фрагмент, а не на строку: инлайн-спаны и
        // многоточие эллипсиса ломают счёт, поэтому считаем настоящие строки по top.
        return new Set(Array.from(д.getClientRects())
          .filter((р) => р.width > 0 && р.height > 0).map((р) => Math.round(р.top))).size;
      };
      const сумма = document.getElementById('mobile-bar-summary');
      const кнопка = document.getElementById('mobile-cart-btn');
      return {
        ширина: document.documentElement.clientWidth,
        высота: Math.round(rect.height),
        отрыв: Math.round(window.innerHeight - rect.bottom),
        зонаТокена: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mobile-bar-h')),
        скрыта: капсула.hidden,
        строкМетка: строки(document.querySelector('.mobile-bar-label')),
        строкСумма: строки(сумма),
        строкКнопка: строки(кнопка),
        обрезаноСуммы: Math.round(сумма.scrollWidth - сумма.clientWidth),
        обрезаноКнопки: Math.round(кнопка.scrollWidth - кнопка.clientWidth),
        выступКнопки: Math.round(кнопка.getBoundingClientRect().right - rect.right),
        текст: сумма.textContent.trim(),
        позиций: document.getElementById('header-cart-count').textContent.trim(),
        // Потолок строки корзины виден по её же интерфейсу: кнопка «+» гаснет на клиентском
        // лимите упаковок. Без этого проверки ниже могли бы молча мерять полупустую корзину,
        // где сумма заведомо влезает, — и оставаться зелёными при сломанной узкой вёрстке.
        рядов: document.querySelectorAll('.cart-item-row').length,
        рядовНеНаПотолке: Array.from(document.querySelectorAll('.cart-item-row'))
          .filter((ряд) => { const плюс = ряд.querySelector('[data-delta="1"]'); return !плюс || !плюс.disabled; }).length,
      };
    });
    expect(замер.скрыта, `${ширина} px: корзина не наполнилась штатными кликами — замеры ниже ничего не проверяют`).toBe(false);
    expect(замер.рядов, `${ширина} px: в корзине нет строк — наполнение не состоялось`).toBeGreaterThan(0);
    expect(замер.рядовНеНаПотолке, `${ширина} px: ${замер.рядовНеНаПотолке} строк из ${замер.рядов} не добиты до клиентского потолка — переполнение проверялось не на максимальной корзине (${JSON.stringify(замер)})`).toBe(0);
    expect(Number(замер.позиций), `${ширина} px: счётчик корзины не сошёлся с наполнением`).toBeGreaterThan(0);
    expect(Number.isFinite(замер.зонаТокена) && замер.зонаТокена > 0,
      `${ширина} px: со страницы не читается --mobile-bar-h (${замер.зонаТокена}) — проверять не на что`).toBe(true);
    expect(замер.высота + замер.отрыв, `${ширина} px: зона под капсулу ${JSON.stringify(замер)} разошлась с константой ${замер.зонаТокена} из токена`).toBe(замер.зонаТокена);
    expect(замер.строкСумма, `${ширина} px: сумма легла в ${замер.строкСумма} строки — резерв ${замер.зонаТокена} px её не удержит`).toBe(1);
    expect(замер.строкМетка, `${ширина} px: метка перенеслась на ${замер.строкМетка} строки`).toBe(1);
    expect(замер.строкКнопка, `${ширина} px: надпись кнопки перенеслась на ${замер.строкКнопка} строки`).toBe(1);
    expect(замер.обрезаноСуммы, `${ширина} px: сумма «${замер.текст}» обрезана на ${замер.обрезаноСуммы} px`).toBe(0);
    expect(замер.обрезаноКнопки, `${ширина} px: надпись кнопки обрезана на ${замер.обрезаноКнопки} px`).toBe(0);
    expect(замер.выступКнопки, `${ширина} px: кнопка выступает за правый край капсулы на ${замер.выступКнопки} px`).toBeLessThanOrEqual(0);
    высоты.push(замер.высота);
  }
  // Сама по себе каждая ширина проходит и с уехавшим на строку текстом, если резерв случайно
  // совпал. Однаковая высота на всех четырёх — то, что держит константу на реальном парке.
  expect(new Set(высоты).size, `высота капсулы разъехалась по ширинам: ${высоты.join(' / ')} px`).toBe(1);
});

test('под капсулой остаётся фон страницы, а не её продолжение', async ({ page }, info) => {
  // Компактная капсула оторвана от краёв экрана, и нижняя зона телефона — это воздух
  // страницы. Bleed-костыль здесь уже не лечение, а новый дефект: растянутый вниз ::after
  // залил бы этот воздух графитом. Тест закрепляет обратное: под капсулой нет ни её цвета,
  // ни перехвата тапа, ни лишной прокрутки, и на компьютере капсулы нет вовсе.
  const sharp = require('sharp');
  test.skip(info.project.name !== 'mobile', 'нижняя зона телефона меряется пикселями на телефонном профиле');

  // Область правки — только телефонная вёрстка. На компьютерной ширине капсула скрыта, и
  // без этого проверки потеря правила @media (min-width: 900px) вернула бы плавающую плашку
  // туда, где её никогда не было.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${staticURL}/index.html`);
  // Корзину наполняем до замера: пустую капсулу прячет атрибут hidden, и на пустой корзине
  // эта проверка проходила бы даже с полностью удалённым медиа-правилом.
  await page.locator('.add-btn:not([disabled])').first().tap();
  const наКомпе = await page.evaluate(() => {
    const капсула = document.querySelector('.mobile-bottom-bar');
    const rect = капсула.getBoundingClientRect();
    return {
      спрятанаАтрибутом: капсула.hidden,
      display: getComputedStyle(капсула).display, высота: Math.round(rect.height), ширина: Math.round(rect.width),
    };
  });
  expect(наКомпе.спрятанаАтрибутом, 'на 1440px корзина осталась пустой — проверка медиа-правила висит в воздухе').toBe(false);
  expect(наКомпе.display, `на 1440px капсула не скрыта: ${JSON.stringify(наКомпе)}`).toBe('none');
  expect(наКомпе.высота * наКомпе.ширина, `на 1440px капсула занимает бокс ${JSON.stringify(наКомпе)}`).toBe(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${staticURL}/index.html`);
  await page.locator('.add-btn:not([disabled])').first().tap();
  await page.waitForSelector('.mobile-bottom-bar:not([hidden])');

  const псевдо = await page.evaluate(() => {
    const ст = getComputedStyle(document.querySelector('.mobile-bottom-bar'), '::after');
    return { content: ст.content, позиция: ст.position, фон: ст.backgroundColor };
  });
  expect(псевдо.content, `под капсулой появился ::after ${JSON.stringify(псевдо)} — bleed-костыль вернулся`).toBe('none');

  const геометрия = await page.evaluate(() => {
    const капсула = document.querySelector('.mobile-bottom-bar');
    const rect = капсула.getBoundingClientRect();
    return {
      низ: Math.round(rect.bottom), левый: Math.round(rect.left), ширина: Math.round(rect.width),
      фон: getComputedStyle(капсула).backgroundColor.match(/\d+/g).map(Number),
    };
  });
  // Полоса между нижним краем капсулы и краем экрана. Сверять её цвет с фоном капсулы
  // напрямую нельзя: текст страницы нарисован тем же графитом, и его пиксели неотличимы от
  // bleed-а. Поэтому замер дифференциальный — одна и та же полоса с капсулой и без неё.
  // Bleed существует только вместе с капсулой и залил бы полосу целиком; контент под
  // капсулой остаётся контентом, когда капсулу скрыть.
  const считатьПолосу = async () => {
    const снимок = await page.screenshot({ clip: { x: геометрия.левый, y: геометрия.низ + 1, width: геометрия.ширина, height: 12 } });
    const { data, info: пиксели } = await sharp(снимок).raw().toBuffer({ resolveWithObject: true });
    let какФон = 0, всего = 0;
    for (let y = 0; y < пиксели.height; y += 1) {
      for (let x = 0; x < пиксели.width; x += 2) {
        const i = (y * пиксели.width + x) * пиксели.channels;
        всего += 1;
        if (геометрия.фон.every((значение, к) => Math.abs(data[i + к] - значение) <= 8)) какФон += 1;
      }
    }
    return { какФон, всего };
  };
  const сКапсулой = await считатьПолосу();
  await page.evaluate(() => { document.querySelector('.mobile-bottom-bar').hidden = true; });
  const безКапсулы = await считатьПолосу();
  await page.evaluate(() => { document.querySelector('.mobile-bottom-bar').hidden = false; });
  expect(сКапсулой.какФон, `капсула красит полосу под собой: ${сКапсулой.какФон} пикселей её цвета из ${сКапсулой.всего}, а без капсулы ${безКапсулы.какФон} — вернулся bleed`).toBeLessThanOrEqual(безКапсулы.какФон);

  // Под капсулой по-прежнему ничего не перехватывает тап.
  const подКапсулой = await page.evaluate((низ) => {
    const rect = document.querySelector('.mobile-bottom-bar').getBoundingClientRect();
    const элемент = document.elementFromPoint(Math.round(rect.left + rect.width / 2), низ + 8);
    return { тег: элемент ? элемент.tagName.toLowerCase() : null, вКапсуле: !!(элемент && элемент.closest('.mobile-bottom-bar')) };
  }, геометрия.низ);
  expect(подКапсулой.вКапсуле, `в полосе под капсулой тап перехватывает ${подКапсулой.тег}`).toBe(false);

  // И лишной прокрутки капсула не добавляет: высота документа = низ футера + резерв под неё.
  const разрыв = await page.evaluate(() => {
    const футер = document.querySelector('.site-footer').getBoundingClientRect().bottom + window.scrollY;
    return Math.abs(Math.round(document.documentElement.scrollHeight - футер - parseFloat(getComputedStyle(document.body).paddingBottom)));
  });
  expect(разрыв, 'капсула раздувает высоту документа — появилась лишная прокрутка').toBe(0);
});

test('тап по карточке доводит покупателя до описания и расчёта цены', async ({ page }, info) => {
  // Раскрытие проверяется на телефонном профиле: тап существует только при тач-эмуляции,
  // а дефект жил именно там, где карточка не влезает в кадр.
  test.skip(info.project.name !== 'mobile', 'тап по карточке проверяется на профиле с тач-эмуляцией');
  // Кадр карточки на телефоне 320px: описание, поле веса и сумма лежат под ним, то есть
  // за нижним краем экрана. Пока тап не раскрывал карточку, покупатель видел мёртвую
  // картинку — и жаловался, что описание и калькулятор «не видны».
  const кусок = catalog.products.find((product) => product.kind === 'piece');
  const второйКусок = catalog.products.filter((product) => product.kind === 'piece')[1];
  const сСоставом = [...catalog.products].sort((a, b) =>
    (b.description || '').length - (a.description || '').length)[0];
  expect(сСоставом.description.length, 'в прайсе нет длинного состава — проверке нечего раскрывать').toBeGreaterThan(240);
  expect(второйКусок, 'в прайсе меньше двух кусковых позиций — проверке нечего оставлять закрытым').toBeTruthy();

  await page.setViewportSize({ width: 390, height: 844 });
  const ошибки = [];
  page.on('pageerror', (event) => ошибки.push(event.message));
  await page.goto(`${staticURL}/index.html`);
  await page.locator('.product-card').first().waitFor();

  const кадр = (id) => page.evaluate((товар) => {
    const карта = document.querySelector(`.product-card[data-product-id="${товар}"]`);
    const слот = карта.querySelector('.selector-dynamic-slot');
    const описание = карта.querySelector('.card-desc');
    const рамка = слот.getBoundingClientRect();
    const капсула = document.querySelector('.mobile-bottom-bar');
    // Та же формула резерва, что в openCard: скрытая при пустой корзине капсула не мешает,
    // а видимая мешает вместе со своим отрывом от нижнего края экрана.
    const мешает = капсула.hidden ? 0 : капсула.offsetHeight + Math.round(parseFloat(getComputedStyle(капсула).bottom));
    const ссылка = карта.querySelector('.card-open');
    const цели = (ссылка.getAttribute('aria-controls') || '').split(' ').filter(Boolean);
    return {
      видна: getComputedStyle(карта).opacity === '1',
      раскрыта: карта.classList.contains('is-open'),
      расчётВКадре: рамка.top >= 0 && рамка.bottom <= window.innerHeight - мешает,
      обрезано: описание ? описание.scrollHeight > описание.clientHeight + 1 : null,
      фокусВРасчёте: слот === document.activeElement || слот.contains(document.activeElement),
      корзина: document.getElementById('header-cart-count').textContent.trim(),
      якорь: ссылка.getAttribute('href') === '#' + товар && location.hash === '#' + товар,
      ссылки: ссылка.tagName === 'A' && !ссылка.closest('button'),
      цели: цели.length > 0 && цели.every((цель) => document.querySelectorAll(`#${цель}`).length === 1),
    };
  }, id);
  const навести = async (id) => {
    await page.locator(`.product-card[data-product-id="${id}"] .card-media`).scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy({ top: -40, behavior: 'instant' }));
    await expect.poll(() => кадр(id), { message: 'карточка не показалась — слой движения не доехал' }).toMatchObject({ видна: true });
  };

  // 1. Кусковой хамон: до тапа расчёта в кадре нет, после — целиком в кадре, и фокус
  // переехал в блок расчёта. Корзина при этом обязана остаться пустой.
  await навести(кусок.id);
  expect((await кадр(кусок.id)).расчётВКадре, 'расчёт и так в кадре: проверка станет холостой').toBe(false);
  await page.locator(`.product-card[data-product-id="${кусок.id}"] .card-media`).tap();
  await expect.poll(() => кадр(кусок.id), { message: 'тап по фотографии не показал калькулятор веса' })
    .toMatchObject({ раскрыта: true, расчётВКадре: true, фокусВРасчёте: true, корзина: '0', цели: true, ссылки: true });

  // 2. Позиция с составом: тап по названию снимает обрезку в три строки, показывает сумму
  // и оставляет в адресе якорь товара — карточку можно отправить ссылкой, как в движке.
  await page.locator(`[data-dept="dept-${сСоставом.category}"]`).click();
  await навести(сСоставом.id);
  expect(await кадр(сСоставом.id), 'состав обрезан, а расчёт уехал за экран — тап обязан это исправить')
    .toMatchObject({ раскрыта: false, обрезано: true, расчётВКадре: false, якорь: false });
  await page.locator(`.product-card[data-product-id="${сСоставом.id}"] .card-open`).click();
  await expect.poll(() => кадр(сСоставом.id), { message: 'тап по названию не раскрыл описание и расчёт' })
    .toMatchObject({ раскрыта: true, обрезано: false, расчётВКадре: true, корзина: '0', якорь: true });

  // 3. Повторный тап по уже раскрытой карточке не дёргает страницу: прыжок на том месте,
  // где покупатель уже читает, выглядит как сбой прокрутки.
  const прокрутка = await page.evaluate(() => window.scrollY);
  await page.locator(`.product-card[data-product-id="${сСоставом.id}"] .card-meta`).tap();
  await page.waitForTimeout(500);
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - прокрутка), 'повторный тап перекрутил страницу').toBeLessThan(2);

  // 4. Раскрытие переживает смену отдела: состояние живёт в state, а не в классе узла.
  await page.locator(`[data-dept="dept-${кусок.category}"]`).click();
  expect((await кадр(кусок.id)).раскрыта, 'смена отдела схлопнула раскрытую карточку').toBe(true);

  // 5. Тап по живому контролу остаётся работой с контролем, а не раскрытием карточки:
  // иначе покупатель, который жмёт в поле веса, теряет ввод вместе с фокусом.
  await навести(второйКусок.id);
  await page.locator(`label[for="custom-weight-${второйКусок.id}"]`).tap();
  await page.waitForTimeout(500);
  expect(await кадр(второйКусок.id), 'тап по полю веса ушёл в раскрытие карточки').toMatchObject({ раскрыта: false, корзина: '0' });
  expect(await page.evaluate(() => document.activeElement.id), 'тап по полю веса не попал в поле ввода')
    .toBe(`custom-weight-${второйКусок.id}`);

  // 6. Тап по кнопке добавления кладёт ровно одну позицию и не прокручивает карточку.
  await page.locator(`.product-card[data-product-id="${второйКусок.id}"] .add-btn`).tap();
  await page.waitForTimeout(500);
  expect(await кадр(второйКусок.id), 'клик по «Добавить в корзину» ещё и раскрыл карточку')
    .toMatchObject({ раскрыта: false, корзина: '1' });

  // 7. Тот же тап по карточке, но с непустой корзиной — когда капсула уже на экране. Шаги
  // 1–2 идут при пустой корзине, где капсула скрыта и резерв ей не нужен, поэтому путь
  // «расчёт поднимается над капсулой» оставался непроверенным в живом DOM.
  const третийКусок = catalog.products.filter((product) => product.kind === 'piece')[2];
  expect(третийКусок, 'в прайсе меньше трёх кусковых позиций — проверке нечего раскрывать').toBeTruthy();
  await page.locator(`[data-dept="dept-${третийКусок.category}"]`).click();
  await навести(третийКусок.id);
  expect(await кадр(третийКусок.id), 'расчёт и так над капсулой: проверка станет холостой')
    .toMatchObject({ корзина: '1', расчётВКадре: false });
  await page.locator(`.product-card[data-product-id="${третийКусок.id}"] .card-media`).tap();
  await expect.poll(() => кадр(третийКусок.id), { message: 'тап при непустой корзине не поднял расчёт над капсулой' })
    .toMatchObject({ раскрыта: true, расчётВКадре: true, корзина: '1' });

  expect(ошибки, 'раскрытие карточки ломает скрипт витрины').toEqual([]);
  const дубли = await page.evaluate(() => {
    const встреченные = new Set();
    const повторы = [];
    for (const узел of document.querySelectorAll('[id]')) {
      if (встреченные.has(узел.id)) повторы.push(узел.id);
      встреченные.add(узел.id);
    }
    return повторы;
  });
  expect(дубли, 'раскрытие карточки продублировало id в живом DOM').toEqual([]);
});

test('сообщение об ошибке поля красится цветом ошибки, а не обычным текстом', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Пароль администратора').fill('совсем-неверный-пароль');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.locator('#admin-password-error')).toHaveText('Неверный пароль');
  const look = await page.evaluate(() => {
    const ошибка = document.querySelector('#admin-password-error');
    const подсказка = document.querySelector('.checkout-hint');
    const probe = document.createElement('span');
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--error-red').trim();
    document.body.append(probe);
    const цветОшибки = getComputedStyle(probe).color;
    probe.remove();
    return { цвет: getComputedStyle(ошибка).color, цветОшибки, цветПодсказки: getComputedStyle(подсказка).color };
  });
  expect(look.цвет, 'ошибка поля печатается не цветом токена --error-red').toBe(look.цветОшибки);
  expect(look.цвет, 'ошибка поля совпадает с цветом обычного текста').not.toBe(look.цветПодсказки);
});

test('экраны не прыгают: накопленный сдвиг макета в пределах «хорошо»', async ({ page }) => {
  // 0.1 — общепринятая граница «хорошо» для CLS. Карточка без width/height, баннер
  // над контентом и статус корзины, поменявший высоту после гидратации, уходят за неё,
  // и глаз это видит, а проверка «страница открылась» — нет.
  await page.addInitScript(() => {
    window.__сдвиг = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.__сдвиг += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  for (const [метка, url] of [
    ['Next /', '/'], ['Next /catalog', '/catalog'], ['Next /cart', '/cart'], ['Pages /', `${staticURL}/index.html`],
  ]) {
    await page.goto(url);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(600);
    const загрузка = await page.evaluate(() => Number(window.__сдвиг.toFixed(4)));
    expect(загрузка, `${метка}: CLS загрузки ${загрузка} ≥ 0.1`).toBeLessThan(0.1);
    // Плеер историй: картинка доезжает до уже открытой рамки.
    await page.evaluate(() => { window.__сдвиг = 0; });
    const пузырёк = page.locator('.story-bubble').first();
    if (await пузырёк.isVisible().catch(() => false)) {
      await пузырёк.click();
      await page.waitForTimeout(900);
      const плеер = await page.evaluate(() => Number(window.__сдвиг.toFixed(4)));
      expect(плеер, `${метка} · плеер историй: CLS ${плеер} ≥ 0.1`).toBeLessThan(0.1);
    }
  }
});

test('ни один id не дублируется в живом DOM обеих витрин', async ({ page }) => {
  // Дубль id молча ломает getElementById, aria-* и for: ссылка ведёт в первый узел,
  // и подпись контрола уходит чужому элементу. Статический гейт веток не видит —
  // здесь именно тот DOM, который получает покупатель.
  const дубли = () => page.evaluate(() => {
    const seen = new Map();
    for (const node of document.querySelectorAll('[id]')) seen.set(node.id, (seen.get(node.id) || 0) + 1);
    return [...seen].filter(([, n]) => n > 1).map(([id, n]) => `${id} x${n}`);
  });
  const маршруты = [
    ['Next /', '/'], ['Next /catalog', '/catalog'], ['Next /about', '/about'], ['Next /cart', '/cart'],
    ['Next /product', `/product/${CUT}`], ['Next /admin', '/admin'], ['Next 404', '/net-takoy-stranicy'],
    ['Pages /', `${staticURL}/index.html`], ['Pages #cart', `${staticURL}/index.html#cart`], ['Pages 404', `${staticURL}/404.html`],
  ];
  for (const [метка, url] of маршруты) {
    await page.goto(url);
    await page.waitForLoadState('load');
    expect(await дубли(), `${метка}: в DOM два узла с одним id`).toEqual([]);
  }
});

test('каждая якорная ссылка на странице ведёт в элемент живого DOM', async ({ page }) => {
  // В исходниках Next id панели — переменная (`id={tab.id}`), поэтому юнит-гейт по тексту
  // файла такую цель не увидит. Здесь сверяем то, что реально отрисовано: битый якорь —
  // это кнопка без эффекта, и покупатель жмёт в пустоту.
  const битые = () => page.evaluate(() => [...document.querySelectorAll('a[href^="#"]')]
    .map((link) => link.getAttribute('href'))
    .filter((href) => href && href.length > 1)
    .filter((href) => !document.getElementById(decodeURIComponent(href.slice(1)))));
  const маршруты = [
    ['Next /', '/'], ['Next /catalog', '/catalog'], ['Next /about', '/about'], ['Next /cart', '/cart'],
    ['Next /admin', '/admin'], ['Next /product', `/product/${CUT}`], ['Next 404', '/net-takoy-stranicy'],
    ['Pages /', `${staticURL}/index.html`], ['Pages #cart', `${staticURL}/index.html#cart`], ['Pages 404', `${staticURL}/404.html`],
  ];
  for (const [метка, url] of маршруты) {
    await page.goto(url);
    await page.waitForLoadState('load');
    expect(await битые(), `${метка}: якорь без цели в отрисованной странице`).toEqual([]);
  }
});

test('кнопки первого экрана обеих витрин действительно перекладывают экран', async ({ page }) => {
  // «Выбрать хамон» и «Найти лавку» — якоря. Если цель не найдена или перехват молчит,
  // нажатие меняет только адрес. Поэтому мерим экран до и после: до нажатия раздела нет
  // в верхней полосе (в Next он ещё и скрыт, пока вкладка не активна), после — он там.
  const состояние = (id) => page.evaluate((target) => {
    const node = document.getElementById(target);
    return node ? { скрыт: node.hidden, top: Math.round(node.getBoundingClientRect().top), экран: window.innerHeight } : null;
  }, id);
  for (const [метка, url, вкладка] of [
    ['Pages', `${staticURL}/index.html`, null],
    ['Next', '/', '#tab-shop'],
  ]) {
    await page.goto(url);
    for (const [текст, id] of [['Найти лавку', 'shop'], ['Выбрать хамон', 'catalog']]) {
      await page.evaluate(() => window.scrollTo(0, 0));
      const до = await состояние(id);
      expect(до, `${метка}: на странице нет #${id}`).not.toBeNull();
      const полоса = Math.round(до.экран / 2);
      expect(до.скрыт || до.top > полоса, `${метка}: #${id} и до нажатия в верхней полосе — проверять нечего`).toBe(true);
      await page.getByRole('link', { name: текст, exact: true }).click();
      await expect.poll(async () => {
        const после = await состояние(id);
        return Boolean(после) && !после.скрыт && после.top >= 0 && после.top <= полоса;
      }, { message: `${метка}: «${текст}» не привёл #${id} в верхнюю полосу`, timeout: 5000 }).toBe(true);
      expect(page.url(), `${метка}: «${текст}» не меняет адрес`).toContain(`#${id}`);
      if (вкладка && id === 'shop') await expect(page.locator(вкладка)).toHaveAttribute('aria-selected', 'true');
    }
  }
});

test('позиции прайса без цены отдаются как «уточнить в лавке»', async ({ page }, info) => {
  for (const surface of ['next', 'static']) {
    await openCatalog(page, surface);
    await pickDept(page, surface, PENDING_CAT);
    const expected = deptCount(PENDING_CAT).pending;
    const previews = page.locator(`#dept-${PENDING_CAT} article[data-preview-id]`);
    await expect(previews).toHaveCount(expected);
    await expect(previews.locator('button')).toHaveCount(0);
    await expect(previews.locator('.price-value')).toHaveText(Array.from({ length: expected }, () => '—'));
    await expect(previews.locator('a[href="tel:+79068960099"]')).toHaveCount(expected);
    for (const image of await previews.locator('img').all()) {
      await image.scrollIntoViewIfNeeded();
      expect(await image.evaluate((element) => element.clientWidth)).toBeGreaterThan(0);
    }
    const active = page.locator('.dept-tabs [aria-pressed="true"],.dept-tabs [aria-selected="true"]');
    await expect(active).toHaveCount(1);
    expect(await active.evaluate((element) => getComputedStyle(element).fontWeight)).toBe('700');
    const barBounds = await page.locator('.dept-tabs').boundingBox();
    const buttonBounds = await active.boundingBox();
    expect(buttonBounds.x).toBeGreaterThanOrEqual(barBounds.x - 1);
    expect(buttonBounds.x + buttonBounds.width).toBeLessThanOrEqual(barBounds.x + barBounds.width + 1);
    await noOverflow(page);
    await screenshot(page, info, `previews-${surface}`);
  }
});

test('весы обеих витрин считают одну и ту же ставку из прайса', async ({ page }) => {
  await page.goto('/#weight-system');
  await page.getByLabel('Что взвешиваем').selectOption(CUT);
  const nextWeight = page.getByLabel('Желаемый вес, г');
  for (const grams of [100, 300, 500]) {
    await nextWeight.fill(String(grams));
    await expectAmount(page.locator('.readout-digits').nth(2), cutPrice(CUT, grams));
  }
  await expectAmount(page.locator('.readout-digits').nth(1), rateOf(CUT));
  await nextWeight.fill('2001');
  await expect(page.locator('.scale-add-btn')).toBeDisabled();

  await page.goto(`${staticURL}/#weight-system`);
  await page.selectOption('#demo-scale-product', CUT);
  let lastGrams = 0;
  for (const grams of [100, 300, 500]) {
    await page.locator(`#demo-scale-chips [data-demo-weight="${grams}"]`).click();
    await expectAmount(page.locator('#demo-scale-price'), cutPrice(CUT, grams));
    lastGrams = grams;
  }
  await expectAmount(page.locator('#demo-scale-rate'), rateOf(CUT));
  await expect.poll(async () => digits(await page.locator('#demo-scale-weight').textContent() || '')).toBe(String(lastGrams));
});

test('табы, фото лавки, типографика и адаптив', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('Geologica');
  expect(await page.evaluate(() => [...document.fonts].some((face) => face.family.includes('Geologica') && !face.family.includes('Fallback') && face.status === 'loaded'))).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cured-ruby').trim().toLowerCase())).toBe('#5b2824');
  await noOverflow(page);
  await screenshot(page, info, 'home');
  const tabs = page.locator('.site-tabs [role="tab"]');
  expect(await tabs.count()).toBe(7);
  for (let index = 0; index < 7; index++) {
    await tabs.nth(index).click();
    await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[role="tabpanel"]:visible')).toHaveCount(1);
    await noOverflow(page);
  }
  await page.getByRole('tab', { name: 'Наша лавка', exact: true }).click();
  const photo = page.getByAltText(/Интерьер лавки/);
  await expect(photo).toBeVisible();
  await expect(photo).toHaveJSProperty('naturalWidth', 720);
  await screenshot(page, info, 'shop');
  await page.goto('/about');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('нас');
  await noOverflow(page);
});

test('обе витрины заявляют эксклюзивное дистрибьюторство «Дома Хамона»', async ({ page }, info) => {
  const CLAIM = ['«Наш Хамон»', 'эксклюзивный дистрибьютор', '«Дом Хамона»', 'Коломна', 'Санкт-Петербургу', 'Ленинградской области'];
  const CANONICAL_CLAIM = '«Наш Хамон» — эксклюзивный дистрибьютор бренда «Дом Хамона» (Коломна) по Санкт-Петербургу и Ленинградской области';
  for (const surface of ['next', 'static']) {
    await page.goto(surface === 'next' ? '/' : `${staticURL}/`);
    const bar = page.locator('.distributor-bar');
    await expect(bar).toBeVisible();
    const barText = normalize((await bar.textContent()) || '');
    // Озвучка скринридера склеивает соседние элементы без пробела — фраза должна читаться целиком.
    expect(barText.replace(/\s+/g, ' ').trim()).toBe(normalize(CANONICAL_CLAIM));
    for (const fact of CLAIM) expect(barText).toContain(normalize(fact));
    // Полоса не липкая. Шапка: на широком экране sticky на top:0, на телефоне (≤679px)
    // уезжает со скроллом — липкая шапка перекрывала контент, и якоря приходилось держать
    // под --header-h. Поэтому здесь две нормы, а не одна.
    expect(await bar.evaluate((element) => getComputedStyle(element).position)).toBe('static');
    // Текст полосы не должен липнуть к краю экрана: контейнер сохраняет горизонтальные отступы.
    expect(await bar.locator('.container').evaluate((element) => {
      const style = getComputedStyle(element);
      return parseFloat(style.paddingLeft) >= 12 && parseFloat(style.paddingRight) >= 12;
    })).toBe(true);
    const narrow = await page.evaluate(() => window.innerWidth <= 679);
    expect(await page.locator('.site-header').evaluate((element) => getComputedStyle(element).position))
      .toBe(narrow ? 'relative' : 'sticky');
    await page.evaluate(() => window.scrollTo(0, 400));
    if (narrow) {
      // Телефон: шапка целиком ушла за верхнюю границу, значит полоса ничего не закрывает.
      expect(await page.locator('.site-header').evaluate((element) => element.getBoundingClientRect().bottom))
        .toBeLessThan(0);
    } else {
      expect(Math.round(await page.locator('.site-header').evaluate((element) => element.getBoundingClientRect().top))).toBe(0);
    }
    // Контраст текста полосы считаем из фактически применённых цветов, а не из ожиданий.
    const contrast = await page.evaluate(() => {
      const channel = (value) => {
        const [r, g, b] = value.match(/\d+/g).map(Number);
        return [r, g, b].map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
      };
      const luminance = (value) => { const [r, g, b] = channel(value); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const bar = document.querySelector('.distributor-bar');
      const strong = getComputedStyle(bar.querySelector('strong')).color;
      const muted = getComputedStyle(bar.querySelector('span')).color;
      const background = getComputedStyle(bar).backgroundColor;
      const ratio = (color) => {
        const [a, b] = [luminance(color), luminance(background)].sort((x, y) => y - x);
        return (a + 0.05) / (b + 0.05);
      };
      return { strong: ratio(strong), muted: ratio(muted) };
    });
    expect(contrast.strong).toBeGreaterThanOrEqual(4.5);
    expect(contrast.muted).toBeGreaterThanOrEqual(4.5);
    const supplier = page.locator('.footer-supplier');
    await supplier.scrollIntoViewIfNeeded();
    const supplierText = normalize((await supplier.textContent()) || '');
    for (const fact of CLAIM.slice(1)) expect(supplierText).toContain(normalize(fact));
    expect(supplierText).toContain(normalize('Окорок, соль и время. Ничего лишнего. Сделано в Коломне.'));
    // Реквизиты поставщика из брендбука не должны притворяться контактами лавки.
    expect(supplierText).not.toContain('101-30-30');
    expect(supplierText).not.toContain('domhamona');
    await noOverflow(page);
    await screenshot(page, info, `distributor-${surface}`);
  }
  await page.goto('/catalog');
  await expect(page.locator('.distributor-bar')).toBeVisible();
});

test('обе витрины грузятся без своих 404, ошибок скриптов и битых картинок', async ({ page, baseURL }) => {
  for (const surface of ['next', 'static']) {
    const origin = surface === 'next' ? new URL(baseURL).origin : new URL(staticURL).origin;
    const errors = [];
    const onConsole = (message) => {
      if (message.type() !== 'error') return;
      // favicon и прочие ресурсы браузер грузит мимо сетевых событий страницы — их видно только здесь.
      if (message.text().startsWith('Failed to load resource')) {
        const url = message.location()?.url || '';
        if (url.startsWith(origin)) errors.push(`resource: ${url}`);
        return;
      }
      errors.push(`console: ${message.text()}`);
    };
    const onPageError = (error) => errors.push(`pageerror: ${error}`);
    const onResponse = (response) => { if (response.status() >= 400 && response.url().startsWith(origin)) errors.push(`http ${response.status()} ${response.url()}`); };
    const onFailed = (request) => {
      if (request.failure()?.errorText === 'net::ERR_ABORTED') return;
      if (request.url().startsWith(origin)) errors.push(`reqfail: ${request.url()}`);
    };
    page.on('console', onConsole);
    page.on('pageerror', onPageError);
    page.on('response', onResponse);
    page.on('requestfailed', onFailed);
    await page.goto(surface === 'next' ? '/' : `${staticURL}/`);
    await page.waitForLoadState('load');
    await page.evaluate(() => document.fonts.ready);
    await page.locator('.footer-supplier').scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
    const broken = await page.evaluate(() => [...document.images].filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.currentSrc));
    expect(broken).toEqual([]);
    expect(errors).toEqual([]);
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    page.off('response', onResponse);
    page.off('requestfailed', onFailed);
  }
});

test('статическая витрина: разделы, фото лавки и демо-оформление', async ({ page }, info) => {
  await page.goto(`${staticURL}/#catalog`);
  const tabs = page.locator('.site-tabs [role="tab"]');
  await expect(tabs).toHaveCount(8);
  for (let index = 0; index < 8; index++) {
    await tabs.nth(index).click();
    await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.site-panel:visible')).toHaveCount(1);
    await noOverflow(page);
  }
  await page.getByRole('tab', { name: 'Наша лавка', exact: true }).click();
  await expect(page.locator('#shop img[src="brand/shop-interior.webp"]')).toHaveJSProperty('naturalWidth', 720);
  await screenshot(page, info, 'static-shop');

  await page.goto(`${staticURL}/#dept-olives`);
  await page.locator(`[data-action="add-to-cart"][data-product-id="${PACK}"]`).click();
  await page.locator('#header-cart-btn').click();
  await expect(page.locator('#cart-sheet')).toHaveClass(/is-open/);
  await expect(page.locator('#header-cart-count')).toHaveText('1');
  await page.locator('[data-deliv-id="pickup"]').click();
  await page.locator('#submit-order-btn').click();
  await expect(page.locator('#form-feedback')).toContainText(/демонстрац|демо/i);
  await page.locator('#customer-name').fill('Локальный тест');
  await page.locator('#customer-phone').fill('+79991234567');
  await page.locator('#submit-order-btn').click();
  await expect(page.locator('#form-feedback')).toContainText('Это не заказ');
  expect(lastAmount(await page.locator('#form-feedback').textContent())).toBe(String(packOf(PACK).price));
  await expect(page.locator('#header-cart-count')).toHaveText('0');
  await noOverflow(page);
});

test('истории обеих витрин ведут на рабочие разделы и добавляют товар прайса', async ({ page }) => {
  // Кольца историй — только собственные снимки лавки: фото поставщика вне явного git/allowlist не публикуются.
  for (const url of ['/', `${staticURL}/#catalog`]) {
    await page.goto(url);
    const rings = page.locator('.story-art img');
    await expect(rings).toHaveCount(5);
    for (const ring of await rings.all()) {
      await expect.poll(() => ring.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
      // Пузырёк несёт 180-пиксельный знак, выведенный из того же собственного снимка:
      // слот 62 CSS-пикселя, а пять полных кадров стоили ~1 МБ на каждую главную.
      expect(await ring.evaluate((img) => img.getAttribute('src'))).toMatch(/brand\/(hero-slicing|choice-table-1|choice-self|choice-gift|shop-interior)-180\.webp$/);
    }
  }

  await page.goto('/');
  await page.getByRole('button', { name: 'Открыть историю: Честный вес', exact: true }).click();
  // Кадр открытой шторки — полный снимок, а не знак: слот 296 CSS-пикселей на мобайле,
  // и монтируется он только при открытии (закрытая шторка под `display: none` грузится наравне).
  await expect(page.locator('.story-visual img')).toHaveAttribute('src', /brand\/choice-self\.webp$/);
  await page.getByRole('button', { name: 'Посчитать на весах', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Как считаем вес', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.scale-readout')).toBeVisible();
  await page.getByRole('tab', { name: 'Каталог', exact: true }).click();
  await page.getByRole('button', { name: 'Открыть историю: Выдержка', exact: true }).click();
  await page.getByRole('button', { name: 'Открыть гид по выдержке', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Выдержка', exact: true })).toHaveAttribute('aria-selected', 'true');

  await page.goto(`${staticURL}/#catalog`);
  await page.locator('[data-story-idx="0"]').click();
  await expect(page.locator('#stories-player')).toHaveClass(/is-open/);
  expect(lastAmount(await page.locator('#story-action-btn').textContent())).toBe(String(cutPrice(CUT, 300)));
  await page.locator('#story-action-btn').click();
  await expect(page.locator('#header-cart-count')).toHaveText('1');
  await expect(page.locator('.cart-item-title').first()).toHaveText(ENTRIES.get(CUT).title);
});

test('фото подборок сохраняют разметку владельца без вымышленных цен', async ({ page }, info) => {
  for (const [label, url] of [['next', '/#scenarios'], ['static', `${staticURL}/#scenarios`]]) {
    await page.goto(url);
    for (const panel of ['scenarios', 'buyer-choices']) {
      const tab = page.locator('.site-tabs [role="tab"]').filter({ hasText: panel === 'scenarios' ? 'К столу и в подарок' : 'Выбор покупателей' });
      await tab.click();
      const gallery = page.locator(`#${panel} .photo-choice-gallery`);
      await expect(gallery.locator('.photo-choice-group')).toHaveCount(3);
      const mapping = { self: ['choice-self.webp'], table: ['choice-table-1.webp', 'choice-table-2.webp'], gift: ['choice-gift.webp'] };
      for (const [category, files] of Object.entries(mapping)) {
        const group = gallery.locator(`[data-choice-category="${category}"]`);
        await expect(group.locator('img')).toHaveCount(files.length);
        for (let index = 0; index < files.length; index++) {
          const image = group.locator('img').nth(index);
          await expect(image).toHaveAttribute('src', new RegExp(files[index]));
          await image.scrollIntoViewIfNeeded();
          await expect(image).toHaveJSProperty('naturalWidth', 720);
        }
      }
      await expect(gallery.locator('.scenario-total,.price-value')).toHaveCount(0);
      await noOverflow(page);
      await screenshot(page, info, `photos-${label}-${panel}`);
    }
  }
});

test('наборы прайса считаются по реальным фасовкам и добавляются целиком', async ({ page }) => {
  await page.goto('/#scenarios');
  for (const kit of catalog.kits) {
    await expectAmount(page.locator('.scenario-card').filter({ hasText: kit.title }).locator('.scenario-total'), kitPrice(kit.id));
  }
  const addKit = page.locator('.scenario-card').filter({ hasText: KITS.self.title }).getByRole('button', { name: 'Добавить весь набор' });
  await готовККлику(addKit, 'набор «Для себя» на панели подборок');
  await addKit.click();
  await expect(page.locator('[data-cart-badge]')).toHaveText(String(KITS.self.items.length));
  await page.goto('/cart');
  await expect(page.locator('.cart-item-row')).toHaveCount(KITS.self.items.length);
  await expectAmount(page.locator('.cart-total-sum'), kitPrice('self'));

  await page.goto(`${staticURL}/#scenarios`);
  for (const kit of catalog.kits) {
    await expectAmount(page.locator('.scenario-card').filter({ hasText: kit.title }).locator('.scenario-total'), kitPrice(kit.id));
  }
  await page.locator('.scenario-card[data-set-id="self"] [data-action="add-set"]').click();
  await expect(page.locator('#header-cart-count')).toHaveText(String(KITS.self.items.length));
});

test('фильтр выдержки на обеих витринах оставляет только подходящие позиции', async ({ page }) => {
  const agedPiece = PRICED.filter((product) => product.category === 'piece' && product.agingMonths >= 20 && product.agingMonths <= 22);
  expect(agedPiece.length).toBeGreaterThan(0);
  await page.goto('/catalog?category=piece&aging=20-22');
  await expect(page.locator('#dept-piece article[data-product-id]')).toHaveCount(agedPiece.length);
  for (const product of agedPiece) await expect(page.locator(`#dept-piece [data-product-id="${product.id}"]`)).toHaveCount(1);
  await page.goto('/catalog?category=sliced&aging=20-22');
  const agedSliced = PRICED.filter((product) => product.category === 'sliced' && product.agingMonths >= 20 && product.agingMonths <= 22);
  expect(await page.locator('#dept-sliced article[data-product-id]').count()).toBe(agedSliced.length);

  await page.goto(`${staticURL}/#dept-piece`);
  await page.locator('[data-filter-aging="20-22"]').click();
  await expect(page.locator('#dept-piece article[data-product-id]')).toHaveCount(agedPiece.length);
  await page.locator('[data-filter-aging="24"]').click();
  const aged24 = PRICED.filter((product) => product.category === 'piece' && product.agingMonths >= 24);
  await expect(page.locator('#dept-piece article[data-product-id]')).toHaveCount(aged24.length);
});

test('клавиатура, фокус drawer и доступность', async ({ page }, info) => {
  await page.goto('/');
  const catalog = page.getByRole('tab', { name: 'Каталог', exact: true });
  await catalog.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'К столу и в подарок', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(catalog).toBeFocused();
  if (info.project.name !== 'desktop') {
    const menu = page.getByRole('button', { name: 'Открыть меню', exact: true });
    await menu.click();
    const dialog = page.getByRole('dialog', { name: 'Меню лавки', exact: true });
    await expect(dialog).toBeVisible();
    for (let index = 0; index < 14; index++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.getElementById('menu-drawer').contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
  }
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  const violations = result.violations.map((item) => ({ id: item.id, impact: item.impact, nodes: item.nodes.length }));
  fs.writeFileSync(path.join(root, `test-results/a11y-${info.project.name}.json`), JSON.stringify(result, null, 2));
  expect(violations).toEqual([]);
});

test('полировка обеих витрин — selection, tap, скроллбар, мета, hover и press-отклик', async ({ page }) => {
  for (const surface of ['next', 'static']) {
    await page.goto(surface === 'next' ? '/' : `${staticURL}/`);
    await page.waitForLoadState('load');
    const base = await page.evaluate(() => {
      const html = getComputedStyle(document.documentElement);
      const meta = (n) => document.querySelector(`meta[name="${n}"], meta[property="${n}"]`)?.content || '';
      return {
        selection: getComputedStyle(document.body, '::selection').backgroundColor,
        tap: html.webkitTapHighlightColor,
        gutter: html.scrollbarGutter,
        theme: meta('theme-color'),
        ogImage: meta('og:image'),
        canonical: document.querySelector('link[rel="canonical"]')?.href || '',
      };
    });
    expect(base.selection).toBe('rgb(91, 40, 36)');
    expect(base.tap).toBe('rgba(91, 40, 36, 0.16)');
    expect(base.gutter).toBe('stable');
    expect(base.theme).toBe('#5B2824');
    // Соцпревью — горизонтальная карточка 1200×630 из макро-кадра нарезки: портрет интерьера
    // мессенджеры резали по бокам. Файл лежит в git обоих корней (гейт ассетов держит).
    expect(base.ogImage).toContain('og-card.jpg');
    expect(base.canonical).not.toBe('');
    const card = page.locator('.product-card').first();
    await card.scrollIntoViewIfNeeded();
    const styleOf = (el) => el.evaluate((e) => { const s = getComputedStyle(e); return [s.backgroundColor, s.borderColor, s.boxShadow, s.transform].join('|'); });
    const before = await styleOf(card);
    await card.hover();
    await expect.poll(() => styleOf(card), { timeout: 3000 }).not.toBe(before);
    const button = page.locator('.add-btn').first();
    // На mobile виджет связи прижат к правому нижнему краю и накрывает кнопку, если та
    // оказалась у нижней границы экрана. Для проверки press-отклика ставим её в центр.
    await button.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const box = await button.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect.poll(() => button.evaluate((e) => getComputedStyle(e).transform), { timeout: 3000 }).toContain('0.97');
    await page.mouse.up();
    // Тач-цели: эффективная зона не меньше 24×24 (WCAG 2.2 AA); radio считаем по обёртке-label.
    const tooSmall = await page.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll('a[href], button, input, select, [role="tab"], [role="radio"]')) {
        const s = getComputedStyle(el);
        const b0 = el.getBoundingClientRect();
        if (!b0.width || !b0.height || s.visibility === 'hidden' || s.display === 'none') continue;
        const target = (el.matches('input[type="radio"], input[type="checkbox"]') && el.closest('label')) || el;
        const b = target.getBoundingClientRect();
        if (b.width < 24 || b.height < 24) out.push(`${el.tagName}.${(el.className || '').toString().slice(0, 30)} ${Math.round(b.width)}x${Math.round(b.height)}`);
      }
      return out;
    });
    expect(tooSmall).toEqual([]);
    if (surface === 'static') {
      const ratios = await page.evaluate(() => [...document.querySelectorAll('img[src*="logo-"]')].map((i) => ({
        src: i.getAttribute('src'), w: Number(i.getAttribute('width')), h: Number(i.getAttribute('height')),
      })));
      expect(ratios.length).toBeGreaterThan(2);
      for (const r of ratios) {
        expect(r.w).toBeGreaterThan(0);
        expect(r.h).toBeGreaterThan(0);
        const intrinsic = r.src.includes('horizontal') ? 342.599 / 85.125 : 214.996 / 174.495;
        expect(Math.abs(r.w / r.h - intrinsic) / intrinsic).toBeLessThan(0.02);
      }
    }
    await noOverflow(page);
  }
});

test('профиль «меньше движения» глушит прокрутку, переходы и полёт в корзину', async ({ page }) => {
  // Весь набор идёт с reducedMotion:'reduce' (playwright.config.cjs), поэтому плавная ветка
  // в браузере не проверяется никогда, а reduce-ветка — молча: удали медиазапрос, тесты просто
  // станут медленнее и шумнее. Здесь один и тот же замер снимается в обоих профилях, и разница
  // обязана быть видна числами.
  const замер = () => page.evaluate(() => {
    const вмс = (list) => list.split(',').map((value) => Math.round(parseFloat(value) * 100000) / 100);
    const button = document.querySelector('.btn-primary');
    return { scroll: getComputedStyle(document.documentElement).scrollBehavior, переходы: button ? вмс(getComputedStyle(button).transitionDuration) : null };
  });

  for (const [метка, url] of [['Next', '/'], ['Pages', `${staticURL}/index.html`]]) {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(url);
    await page.waitForLoadState('load');
    const обычно = await замер();
    expect(обычно.переходы, `${метка}: на странице нет .btn-primary — сверять нечего`).not.toBeNull();
    expect(обычно.scroll, `${метка}: без настройки прокрутка не плавная — проверка была бы пустой`).toBe('smooth');
    expect(Math.max(...обычно.переходы), `${метка}: без настройки переход кнопки ${обычно.переходы}мс`).toBeGreaterThanOrEqual(100);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const снижено = await замер();
    expect(снижено.scroll, `${метка}: prefers-reduced-motion не отключает плавную прокрутку`).toBe('auto');
    // Под reduce декларация одна («transition-duration: .01ms»), поэтому список из трёх
    // значений сжимается в одно — сравнивать длину нельзя, только величину каждого.
    expect(снижено.переходы.length, `${метка}: под reduce переходов не осталось вовсе`).toBeGreaterThan(0);
    expect(снижено.переходы.every((d) => d <= 0.01), `${метка}: prefers-reduced-motion не глушит переходы кнопки — ${снижено.переходы}мс`).toBe(true);
  }

  // Полёт иконки запускает JS, а не CSS, поэтому его считаем по собственному событию:
  // под «меньше движения» гард обязан не допустить даже диспатча. Токен в DOM сравнивать
  // нельзя — он живёт 0,58 с и зависит от того, успел ли подкачаться gsap-чанк.
  const считатель = () => page.evaluate(() => {
    window.nhFlyCount = 0;
    window.addEventListener('nh-fly-token', () => { window.nhFlyCount += 1; });
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(`/product/${PACK}`);
  await page.waitForLoadState('load');
  await считатель();
  await добавитьВКорзину(page, 'Next, профиль по умолчанию');
  await expect.poll(() => page.evaluate(() => window.nhFlyCount), 'Next: без настройки добавление в корзину не запускает полёт').toBe(1);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/product/${PACK}`);
  await page.waitForLoadState('load');
  await считатель();
  await добавитьВКорзину(page, 'Next, профиль «меньше движения»');
  // Корзина живёт в localStorage контекста, поэтому к этому моменту в ней уже лежит
  // добавка из ветки «по умолчанию»: цифра обязана быть 2. До гейта готовности второй
  // клик терялся в негидратированную кнопку, badge читался как 1 и проверка «ноль
  // полётов» проходила молча — не потому что гард глушит, а потому что не срабатывал
  // сам полёт. Значит сначала доказываем, что оба добавления состоялись, и только
  // затем требуем ноль токенов.
  await expect(page.locator('[data-cart-badge]'), 'Next: под «меньше движения» товар не добавился — сверять глушение нечем').toHaveText('2');
  await expect.poll(() => page.evaluate(() => window.nhFlyCount), 'Next: под «меньше движения» полёт всё равно диспатчится').toBe(0);
  expect(await page.evaluate(() => document.querySelectorAll('.flying-token').length), 'Next: под «меньше движения» в DOM появился летящий токен').toBe(0);

  // На бумажной витрине gsap приходит с CDN, поэтому локально полёта нет ни при каком профиле.
  // Её гард проверяем по исходнику: обе фирменные сцены обязаны спрашивать настройку системы.
  const paper = fs.readFileSync(path.resolve(root, '../index.html'), 'utf8');
  for (const имя of ['flyTokenToCart', 'bounceOlivesInCard']) {
    const начало = paper.indexOf(`function ${имя}(`);
    expect(начало, `бумажная витрина: сцена ${имя} пропала из исходника`).toBeGreaterThan(-1);
    const следующий = paper.indexOf('\nfunction ', начало + 1);
    const тело = paper.slice(начало, следующий < 0 ? начало + 1200 : следующий);
    expect(тело.includes('prefersReducedMotion()'), `бумажная витрина: ${имя} не проверяет «меньше движения»`).toBe(true);
  }
});

test('статичная витрина живёт без CDN — шрифты и gsap недоступны, корзина работает', async ({ page }) => {
  const errors = [];
  const external = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('request', (request) => { if (!request.url().startsWith(staticURL)) external.push(request.url()); });
  await page.route('**cdnjs.cloudflare.com/**', (route) => route.abort());
  await page.route('**fonts.googleapis.com/**', (route) => route.abort());
  await page.route('**fonts.gstatic.com/**', (route) => route.abort());
  await page.goto(`${staticURL}/#dept-olives`);
  await page.waitForLoadState('load');
  await page.evaluate(() => document.fonts.ready);
  const fonts = await page.evaluate(() => {
    const width = (family, weight) => {
      const span = document.createElement('span');
      span.textContent = 'Хамон в Коломне';
      span.style.cssText = `position:absolute;left:-9999px;font-size:64px;font-weight:${weight};font-family:${family}`;
      document.body.appendChild(span);
      const w = span.getBoundingClientRect().width;
      span.remove();
      return w;
    };
    return {
      geologicaRu: document.fonts.check('600 16px Geologica', 'Хамон соль время'),
      playfairRu: document.fonts.check('700 32px "Playfair Display"', 'Хамон'),
      geologicaAxis: width("'Geologica'", 400) !== width("'Geologica'", 600),
      playfairAxis: width("'Playfair Display'", 700) !== width("'Playfair Display'", 800),
      gsap: typeof window.gsap === 'object' || typeof window.gsap === 'function',
    };
  });
  expect(external).toEqual([]);
  expect(fonts.geologicaRu).toBe(true);
  expect(fonts.playfairRu).toBe(true);
  expect(fonts.geologicaAxis).toBe(true);
  expect(fonts.playfairAxis).toBe(true);
  expect(fonts.gsap).toBe(true);
  await page.locator(`[data-action="add-to-cart"][data-product-id="${PACK}"]`).click();
  await expect(page.locator('#header-cart-count')).toHaveText('1');
  await page.locator('#header-cart-btn').click();
  await expect(page.locator('.cart-item-row')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('фото не растягиваются выше исходного разрешения ни на одной витрине', async ({ page }) => {
  // 12 отделов × 2 витрины с декодированием всех кадров: в 45с мобильный проект не вмещается.
  test.setTimeout(150000);
  const measure = async () => {
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await page.evaluate(() => { document.querySelectorAll('img[loading="lazy"]').forEach((image) => { image.loading = 'eager'; }); });
    await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode().catch(() => {}))));
    return page.evaluate(() => [...document.images]
      .filter((image) => image.getBoundingClientRect().width > 0 && !image.currentSrc.endsWith('.svg') && image.naturalWidth > 0)
      .map((image) => ({ src: image.currentSrc.split('/').pop(), rendered: Math.round(image.getBoundingClientRect().width), natural: image.naturalWidth })));
  };
  for (const surface of ['next', 'static']) {
    for (const cat of CATS) {
      // Next отдаёт отдел по `?category` прямо в первом HTML; `#dept-…` без параметра появляется
      // только после гидратации (hashchange → replaceState → перерисовка), и на нагруженном
      // мобильном проекте эта цепочка не вмещалась в бюджет ожидания — гейт падал на отсутствии
      // id, а не на размере фотографии. Замер от серверного URL тот же самый.
      await page.goto(surface === 'next' ? `/catalog?category=${cat}` : `${staticURL}/#dept-${cat}`);
      await expect(page.locator(`#dept-${cat}`), `${surface} ${cat}: отдел не отрисован — сверять фотографии нечем`).toBeVisible();
      for (const row of await measure()) {
        expect(row.rendered, `${surface} ${cat} ${row.src}`).toBeLessThanOrEqual(row.natural + 1);
      }
    }
    await page.goto(surface === 'next' ? '/#shop' : `${staticURL}/#shop`);
    const supplier = await measure();
    const strip = supplier.filter((row) => row.src.startsWith('supplier-'));
    expect(strip.length).toBe(2);
    for (const row of strip) {
      expect(row.natural).toBeGreaterThanOrEqual(700);
      // Крупные кадры поставщика точны и на retina: два device-пикселя на исходный.
      expect(row.rendered * 2).toBeLessThanOrEqual(row.natural + 2);
    }
    // Первый экран обеих витрин ведёт реальное макрофото нарезки, а не вектор. Кадр теперь
    // приходит вариантом из srcset по измеренному слоту, поэтому сверяется не имя файла, а
    // честность выбора: источник обязан покрывать device-пиксели слота. Заврёт `sizes` —
    // покупатель увидит мыло, и гейт поймает это на том же замере.
    await page.goto(surface === 'next' ? '/' : `${staticURL}/`);
    const dpr = await page.evaluate(() => window.devicePixelRatio);
    const hero = (await measure()).find((row) => row.src.startsWith('hero-slicing'));
    expect(hero, `${surface} hero photo`).toBeTruthy();
    expect(hero.natural, `${surface} hero: вариант тоньше слота (${hero.natural}px на ${Math.round(hero.rendered * dpr)} device-пикселей)`).toBeGreaterThanOrEqual(hero.rendered * dpr - 1);
    expect(hero.rendered).toBeLessThanOrEqual(hero.natural + 1);
  }
  await page.goto('/product/nf-00000187');
  const detail = await measure();
  const tiny = detail.find((row) => row.src === 'nf-00000187.webp');
  expect(tiny).toBeTruthy();
  expect(tiny.rendered).toBeLessThanOrEqual(tiny.natural + 1);
});

test('активный таб или фильтр всегда визуально отличается от неактивного', async ({ page }) => {
  // На бумажной витрине выдержка — чипы, в движке это селект: списки групп различаются намеренно.
  const groupsFor = (surface) => ['.site-tabs button', '.dept-tabs button', '.magnet-btn', ...(surface === 'static' ? ['.filter-btn'] : [])];
  // В одной группе состояние живёт в aria-атрибуте, а в другой — во вложенном радио: сравниваем
  // активный элемент с неактивным соседом из того же переключателя, а не со всем сайтом.
  const probe = (page2, selectors) => page2.evaluate((list) => list.flatMap((sel) => {
    const state = (el) => {
      const aria = ['aria-selected', 'aria-pressed', 'aria-checked'].map((a) => el.getAttribute(a)).find((v) => v === 'true' || v === 'false');
      if (aria) return aria === 'true';
      const input = el.querySelector('input[type="radio"], input[type="checkbox"]');
      return input ? input.checked : null;
    };
    const read = (el) => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.color, s.borderTopColor, s.borderBottomWidth, s.fontWeight].join('|');
    };
    return [...document.querySelectorAll(sel)]
      .filter((el) => state(el) === true)
      .map((el) => {
        const siblings = [...(el.parentElement || el).querySelectorAll(sel)];
        const inactive = siblings.find((x) => state(x) === false);
        return { sel, comparable: Boolean(inactive), same: inactive ? read(el) === read(inactive) : null, text: (el.textContent || '').slice(0, 24) };
      });
  }), selectors);
  for (const surface of ['next', 'static']) {
    const results = [];
    const lone = [];
    for (const route of [surface === 'next' ? '/' : `${staticURL}/`, ...(CATS.map((cat) => surface === 'next' ? `/catalog#dept-${cat}` : `${staticURL}/#dept-${cat}`))]) {
      await page.goto(route);
      if (route.includes('dept-')) await expect(page.locator(`#dept-${route.split('dept-')[1]}`)).toBeVisible();
      // Весовые чипы становятся нажатыми только после выбора, поэтому сначала выбираем порцию.
      await page.evaluate(() => { const chip = document.querySelector('.magnet-btn'); if (chip) chip.click(); });
      // Чипы формата появляются, только когда у позиции два и более варианта.
      results.push(...await probe(page, [...groupsFor(surface), '.option-chip']));
      lone.push(...await page.evaluate(() => [...document.querySelectorAll('[role="radiogroup"], fieldset.product-options')]
        .map((group) => ({ group, n: group.querySelectorAll('[role="radio"], input[type="radio"]').length }))
        .filter(({ group, n }) => n === 1)
        .map(({ group }) => (group.getAttribute('aria-label') || group.className) + ' · один вариант как выбор')));
    }
    // Группа из одного варианта — это не выбор: единственный формат обязан быть текстом.
    expect(lone, `${surface}: псевдовыбор формата`).toEqual([]);
    const comparable = results.filter((r) => r.comparable);
    const broken = comparable.filter((r) => r.same);
    expect(broken.map((r) => `${surface} ${r.sel} «${r.text}» выглядит как сосед`)).toEqual([]);
    expect([...new Set(comparable.map((r) => r.sel))]).toEqual(expect.arrayContaining(groupsFor(surface)));
  }
});

// Наведение курсора не имеет права стирать выбранное состояние: на бумажной витрине и в движке
// активный таб обязан оставаться контрастным, пока по нему ведёт мышь.
test('выбранное состояние остаётся читаемым под курсором', async ({ page }) => {
  const contrast = (a, b) => {
    const lin = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
    const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
  };
  const bars = ['.site-tabs button', '.dept-tabs button'];
  const probe = (node, selector) => {
    const rgba = (value) => {
      const n = String(value).match(/[\d.]+/g);
      return n ? [Number(n[0]), Number(n[1]), Number(n[2]), n.length > 3 ? Number(n[3]) : 1] : [0, 0, 0, 0];
    };
    const behind = (current0) => {
      for (let current = current0; current; current = current.parentElement) {
        const color = rgba(getComputedStyle(current).backgroundColor);
        if (color[3] > 0) return color;
      }
      return [255, 255, 255, 1];
    };
    const s = getComputedStyle(node);
    const siblings = [...node.parentElement.querySelectorAll(selector)];
    const inactive = siblings.find((x) => x !== node);
    const style = (x) => { const c = getComputedStyle(x); return [c.backgroundColor, c.color, c.fontWeight].join('|'); };
    return {
      fg: rgba(s.color), bg: behind(node), text: (node.textContent || '').trim().slice(0, 24),
      signature: [s.backgroundColor, s.color, s.fontWeight].join('|'),
      inactiveSignature: inactive ? style(inactive) : null,
    };
  };
  for (const surface of ['next', 'static']) {
    const violations = [];
    const routes = surface === 'next' ? ['/', '/catalog'] : [`${staticURL}/`, `${staticURL}/#catalog`];
    for (const route of routes) {
      await page.goto(route);
      await page.waitForLoadState('load');
      for (const sel of bars) {
        const active = page.locator(`${sel}[aria-selected="true"],${sel}[aria-pressed="true"]`);
        for (let i = 0; i < await active.count(); i += 1) {
          const el = active.nth(i);
          await el.scrollIntoViewIfNeeded();
          await el.hover();
          // Ждём конца CSS-перехода: стиль в момент наведения ещё старый, им проверять нельзя.
          let measured = null;
          let previous = null;
          await expect.poll(async () => {
            measured = await el.evaluate(probe, sel);
            const stable = previous !== null && previous === measured.signature;
            previous = measured.signature;
            return stable ? 'stable' : 'moving';
          }, { timeout: 3000, intervals: [120, 120, 120] }).toBe('stable');
          const ratio = contrast(measured.fg, measured.bg);
          const sameAsInactive = measured.inactiveSignature !== null && measured.signature === measured.inactiveSignature;
          if (ratio < 4.5 || sameAsInactive) {
            violations.push(`${route} ${sel} «${measured.text}»: контраст ${ratio.toFixed(2)}${sameAsInactive ? ', как у соседа' : ''}`);
          }
        }
      }
    }
    expect(violations, `${surface}: выбранное состояние под курсором`).toEqual([]);
  }
});

test('в CSS обеих витрин нет мёртвых классов и якорей на несуществующие id', () => {
  const ruleSelectors = (css) => css.split(/\r?\n/).flatMap((raw) => {
    const media = /^@media [^{]+\{\s*(.+?)\s*\}\s*$/.exec(raw);
    const body = media ? media[1] : raw;
    const open = body.indexOf('{');
    if (open < 0 || (body.match(/\{/g) || []).length !== 1 || (body.match(/\}/g) || []).length !== 1) return [];
    const head = body.slice(0, open);
    if (/^\s*(\/\*|@|\})/.test(head)) return [];
    return head.split(',').map((s) => s.trim()).filter(Boolean);
  });
  const mentions = (token, text) => new RegExp(`[^\\w-]${token}(?:[^\\w-]|$)`).test(text);
  const audit = (label, cssText, markupText) => {
    const selectors = ruleSelectors(cssText);
    const deadClass = selectors.filter((s) => [...s.matchAll(/\.([A-Za-z][\w-]*)/g)].some((m) => !mentions(m[1], markupText)));
    const deadId = selectors.filter((s) => [...s.matchAll(/#([A-Za-z][\w-]*)/g)].some((m) => !new RegExp(`id=[\"']${m[1]}[\"']`).test(markupText)));
    expect(deadClass.length + deadId.length, `${label}: selectors=${selectors.length} deadClass=[${deadClass}] deadId=[${deadId}]`).toBe(0);
    return selectors.length;
  };
  const html = fs.readFileSync(path.resolve(root, '../index.html'), 'utf8');
  const htmlCss = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
  const styleStart = html.indexOf('<style>');
  const styleEnd = html.indexOf('</style>', styleStart);
  expect(styleStart).toBeGreaterThanOrEqual(0);
  expect(styleEnd).toBeGreaterThan(styleStart);
  const htmlMarkup = html.slice(0, styleStart) + html.slice(styleEnd + '</style>'.length);
  expect(htmlMarkup).not.toMatch(/<style\b/i);
  const nextCss = fs.readFileSync(path.resolve(root, 'app/globals.css'), 'utf8');
  const nextMarkup = ['app', 'components'].flatMap((dir) => fs.readdirSync(path.resolve(root, dir), { recursive: true })
    .filter((f) => /\.(tsx|ts)$/.test(String(f)))
    .map((f) => fs.readFileSync(path.resolve(root, dir, String(f)), 'utf8')));
  expect(audit('бумажная витрина', htmlCss, htmlMarkup) > 300).toBe(true);
  expect(audit('движок', nextCss, nextMarkup.join('\n')) > 300).toBe(true);
});

test('надзаголовки без капс-разрядки, а счётчик каталога честный ещё до JS', async ({ page }) => {
  const html = fs.readFileSync(path.resolve(root, '../index.html'), 'utf8');
  const cssOf = (text) => [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
  const capsStamp = (label, css) => css.split(/\r?\n/)
    .filter((line) => /text-transform:\s*uppercase/.test(line)
      && parseFloat((/letter-spacing:\s*([\d.]+)/.exec(line) || [])[1] || '0') >= 0.1)
    .map((line) => `${label}: ${line.trim()}`);
  const stamped = [
    ...capsStamp('бумажная витрина', cssOf(html)),
    ...capsStamp('движок', fs.readFileSync(path.resolve(root, 'app/globals.css'), 'utf8')),
  ];
  expect(stamped, `капс-разрядка ≥ 0.1em: [${stamped}]`).toEqual([]);

  const label = `${catalog.products.length} с ценой · ${(catalog.previews || []).length} уточняются`;
  const initial = /id="catalog-count"[^>]*>([^<]*)</.exec(html)[1].trim();
  expect(initial, 'подложка счётчика до запуска JS').toBe(label);
  await page.goto(`${staticURL}/index.html`);
  await expect(page.locator('#catalog-count')).toHaveText(label);
});

test('свинки нет нигде: вето маркетолога от 8 ноября, а полёт в корзину цел', async ({ page }) => {
  const sources = {
    'бумажная витрина': fs.readFileSync(path.resolve(root, '../index.html'), 'utf8'),
    'globals.css': fs.readFileSync(path.resolve(root, 'app/globals.css'), 'utf8'),
    'компоненты': fs.readdirSync(path.resolve(root, 'components')).map((f) => fs.readFileSync(path.resolve(root, 'components', f), 'utf8')).join('\n'),
    'страницы': fs.readdirSync(path.resolve(root, 'app'), { recursive: true, encoding: 'utf8' }).filter((f) => /page\.tsx$/.test(f)).map((f) => fs.readFileSync(path.resolve(root, 'app', f), 'utf8')).join('\n'),
  };
  const banned = Object.entries(sources).flatMap(([label, text]) =>
    (text.match(/[^\n]*(?:pig|свинк)[^\n]*/gi) || []).map((line) => `${label}: ${line.trim().slice(0, 80)}`));
  expect(banned, `образ свинки запрещён: [${banned.join(' || ')}]`).toEqual([]);
  expect(sources['бумажная витрина'], 'бумажная витрина: полёт иконки в корзину').toMatch(/flyTokenToCart/);
  expect(sources['компоненты'], 'движок: полёт иконки в корзину').toMatch(/flyTokenToCart/);
  for (const url of [`/product/${PACK}`, `${staticURL}/index.html`]) {
    await page.goto(url);
    const found = await page.evaluate(() => ({
      idsWithPig: [...document.querySelectorAll('[id]')].filter((el) => /pig/i.test(el.id)).map((el) => el.id),
      classesWithPig: [...document.querySelectorAll('[class]')].flatMap((el) => [...el.classList]).filter((c) => /pig/i.test(c)),
      pigInMarkup: /pig|свинк/i.test(document.documentElement.innerHTML),
    }));
    expect(found.idsWithPig, `${url}: id со свинкой`).toEqual([]);
    expect(found.classesWithPig, `${url}: классы со свинкой`).toEqual([]);
    expect(found.pigInMarkup, `${url}: свинка в разметке страницы`).toBe(false);
  }
});

test('удаление позиции можно отменить без таймера и потери фокуса', async ({ page }) => {
  await page.goto(`/product/${PACK}`);
  await добавитьВКорзину(page);
  await page.goto('/cart');
  await page.clock.install();
  await page.locator('.cart-item-row .cart-remove-btn').click();
  await expect(page.locator('.cart-item-row')).toHaveCount(0);
  const undo = page.getByRole('button', { name: 'Вернуть', exact: true });
  await expect(undo).toBeFocused();
  await page.clock.fastForward(9000);
  await expect(undo).toBeVisible();
  await expect(undo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.cart-item-row')).toHaveCount(1);
  await expect(page.locator('[data-cart-badge]')).toHaveText('1');
  await expect(page.locator('.cart-item-row .cart-remove-btn')).toBeFocused();
  await expect(undo).toHaveCount(0);

  await page.goto(`${staticURL}/#dept-olives`);
  await page.locator(`[data-action="add-to-cart"][data-product-id="${PACK}"]`).click();
  await page.locator('#header-cart-btn').click();
  await page.locator('.cart-item-row .cart-remove-btn').click();
  await expect(page.locator('.cart-item-row')).toHaveCount(0);
  await expect(page.locator('#cart-undo-btn')).toBeFocused();
  await page.clock.fastForward(9000);
  await expect(page.locator('#cart-undo')).toBeVisible();
  await expect(page.locator('#cart-undo-btn')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.cart-item-row')).toHaveCount(1);
  await expect(page.locator('#header-cart-count')).toHaveText('1');
  await expect(page.locator('.cart-item-row .cart-remove-btn')).toBeFocused();
  await expect(page.locator('#cart-undo')).toBeHidden();
});

test('клавиатурный фокус поиска и категорий остаётся видимым', async ({ page }) => {
  await page.goto('/catalog');
  await page.evaluate(() => document.fonts.ready);
  const search = page.getByRole('searchbox', { name: 'Поиск по всей лавке' });
  await search.fill('несуществующийтовар');
  await page.getByRole('button', { name: 'Очистить поиск' }).focus();
  await page.keyboard.press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  const buttons = page.locator('.dept-tabs button');
  await buttons.first().focus();
  for (let i = 0; i < await buttons.count(); i++) {
    if (i) await page.keyboard.press('Tab');
    await expect(buttons.nth(i)).toBeFocused();
    const visible = await buttons.nth(i).evaluate(button => {
      const r = button.getBoundingClientRect();
      const bar = button.parentElement.getBoundingClientRect();
      return r.left >= bar.left - 1 && r.right <= bar.right + 1;
    });
    expect(visible, `видна подпись категории ${i}`).toBe(true);
  }
});

test('ошибки веса и подписи действий доступны без визуальных догадок', async ({ page }) => {
  for (const surface of ['next', 'static']) {
    await page.goto(surface === 'next' ? `/product/${CUT}` : `${staticURL}/#dept-piece`);
    const weight = surface === 'next' ? page.getByLabel('Желаемый вес отреза, г') : page.locator(`#custom-weight-${CUT}`);
    for (const value of ['300.5', '49', '2001', '']) {
      await weight.fill(value);
      await expect(weight).toHaveAttribute('aria-invalid', 'true');
      await expect(weight).toHaveAccessibleDescription(/Укажите целый вес от 50 до 2[\u00a0 ]000[\u00a0 ]г/);
    }
    await weight.fill('300');
    await expect(weight).toHaveAttribute('aria-invalid', 'false');
  }
  await page.goto(`${staticURL}/#dept-chocolate`);
  for (const link of await page.locator('.preview-contact').all()) {
    await expect(link).toHaveAccessibleName(/^Уточнить в лавке:/);
  }
  await page.goto('/');
  await page.locator('.story-bubble').first().click();
  await expect(page.getByRole('button', { name: 'Назад: предыдущая история' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Далее: следующая история' })).toBeVisible();
});

test('первый экран, переходы и фото подборок сохраняют визуальную ясность', async ({ page }) => {
  const viewport = page.viewportSize();
  for (const surface of ['next', 'static']) {
    await page.setViewportSize(viewport);
    await page.goto(surface === 'next' ? '/' : `${staticURL}/`);
    await page.evaluate(() => document.fonts.ready);
    const hero = page.locator('.hero-light img');
    const image = await hero.boundingBox();
    const bottomBar = surface === 'static' && viewport.width < 900 ? 68 : 0;
    expect(image.y + image.height, `${surface}: фото целиком в первом экране`).toBeLessThanOrEqual(viewport.height - bottomBar);
    const tab = surface === 'next' ? page.locator('#tab-scenarios') : page.locator('.site-tabs [data-tab="scenarios"]');
    await tab.focus();
    await page.keyboard.press('Enter');
    await expect(tab).toBeFocused();
    // Скролл к выбранной панели отдаётся в requestAnimationFrame, поэтому ждем его, а не угадываем.
    await expect.poll(async () => (await page.locator('#scenarios').boundingBox())?.y, { message: `${surface}: выбранный раздел не прячется под hero` }).toBeLessThan(180);
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#tab-buyer-choices')).toBeFocused();
    await expect(page.locator('#tab-buyer-choices')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Space');
    await expect(page.locator('#tab-buyer-choices')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#tab-shop')).toBeFocused();
    await expect(page.locator('#tab-shop')).toHaveAttribute('aria-selected', 'true');
    await page.setViewportSize({ width: 999, height: 1024 });
    await page.goto(surface === 'next' ? '/#buyer-choices' : `${staticURL}/#buyer-choices`);
    for (const photo of await page.locator('#buyer-choices .photo-choice-images img').all()) {
      await photo.scrollIntoViewIfNeeded();
      await expect.poll(() => photo.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
      const size = await photo.evaluate(img => ({ width: img.getBoundingClientRect().width, natural: img.naturalWidth }));
      expect(size.width).toBeLessThanOrEqual(size.natural);
    }
    await page.goto(surface === 'next' ? '/catalog' : `${staticURL}/#catalog`);
    const radius = await page.locator('.product-card').first().evaluate(card => parseFloat(getComputedStyle(card).borderRadius));
    expect(radius).toBeGreaterThanOrEqual(8);
  }
});

// Острый угол считаем дефектом только у закрытой панели: залитый фон или замкнутая рамка,
// размеры не во всю полосу, и ни один предок со скруглением и overflow не срезает углы.
const sharpPanels = () => {
  const clipped = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.overflow !== 'visible' && parseFloat(s.borderTopLeftRadius) > 0.5) return true;
    }
    return false;
  };
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 40 || r.width >= innerWidth * 0.9) continue;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) continue;
    // Fixed-элементы вне вьюпорта — это спрятанная обвязка (skip-link, закрытые шторки), а не панель.
    if (s.position === 'fixed' && (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth)) continue;
    const sides = [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map(parseFloat);
    const fill = (s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.backgroundImage !== 'none');
    if (!fill && !sides.every((v) => v > 0)) continue;
    if (parseFloat(s.borderTopLeftRadius) > 0.5 || parseFloat(s.borderBottomRightRadius) > 0.5) continue;
    if (clipped(el)) continue;
    const cls = (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).filter(Boolean);
    bad.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls.length ? '.' + cls.slice(0, 2).join('.') : ''} ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  return bad;
};

// Полный обход DOM дорогой, поэтому поверхности разведены по отдельным тестам:
// один тест — один surface, иначе не влезает в 45с на проект.
const collectSharp = async (page, label, offenders) => {
  for (const hit of await page.evaluate(sharpPanels)) offenders.push(`${label}: ${hit}`);
};

// Простые позиции без выбора формата: их добавление точно кладёт строку в корзину.
const addPlainItems = async (page) => {
  const buttons = await page.locator('.product-card:not(:has(.option-chip)) .add-btn:not([disabled])').all();
  expect(buttons.length, 'в каталоге есть позиции без выбора формата').toBeGreaterThanOrEqual(3);
  for (const button of buttons.slice(0, 3)) await button.click();
};

test('next: острые углы закрытых панелей убраны', async ({ page }) => {
  const offenders = [];
  await page.goto('/');
  await collectSharp(page, 'главная', offenders);
  await page.locator('.story-bubble').first().click();
  await expect(page.locator('.stories-frame')).toBeVisible();
  await collectSharp(page, 'плеер историй', offenders);
  await page.keyboard.press('Escape');
  await page.locator('.menu-toggle').first().click();
  await expect(page.locator('.menu-drawer.is-open')).toBeVisible();
  await collectSharp(page, 'меню', offenders);
  await page.keyboard.press('Escape');
  await page.goto('/catalog');
  await addPlainItems(page);
  await page.goto('/cart');
  await expect(page.locator('.cart-item-row').first()).toBeVisible();
  await collectSharp(page, 'корзина', offenders);
  await page.goto(`/product/${CUT}`);
  await collectSharp(page, 'карточка товара', offenders);
  expect(offenders, `острые панели next:\n${offenders.join('\n')}`).toEqual([]);
});

test('static: острые углы закрытых панелей убраны', async ({ page }) => {
  const offenders = [];
  await page.goto(`${staticURL}/#catalog`);
  await page.locator('[data-tab="catalog"]').click();
  await collectSharp(page, 'витрина: каталог', offenders);
  for (const tab of await page.locator('.site-tabs button').all()) {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await collectSharp(page, `витрина: ${await tab.getAttribute('data-tab')}`, offenders);
  }
  await page.locator('[data-tab="catalog"]').click();
  await page.locator('.story-bubble').first().click();
  await expect(page.locator('.stories-frame')).toBeVisible();
  await collectSharp(page, 'плеер историй', offenders);
  await page.keyboard.press('Escape');
  await page.locator('#menu-toggle').click();
  await expect(page.locator('.menu-drawer.is-open')).toBeVisible();
  await collectSharp(page, 'меню', offenders);
  await page.keyboard.press('Escape');
  await addPlainItems(page);
  await page.locator('#header-cart-btn').click();
  await expect(page.locator('.cart-sheet.is-open')).toBeVisible();
  await expect(page.locator('.cart-item-row').first()).toBeVisible();
  await collectSharp(page, 'шторка корзины', offenders);
  expect(offenders, `острые панели static:\n${offenders.join('\n')}`).toEqual([]);
});

// Тонкие блоки геометрия обхода не ловит: у полосок истории высота 3px, а полоса
// доставки и поле количества narrower 40px по другой оси.
test('next: полоски историй и поле количества в корзине скруглены', async ({ page }) => {
  await page.goto('/');
  await page.locator('.story-bubble').first().click();
  await expect(page.locator('.stories-frame')).toBeVisible();
  const bars = page.locator('.story-bars span');
  expect(await bars.count(), 'next: полоски прогресса истории').toBeGreaterThanOrEqual(2);
  for (const bar of await bars.all()) {
    expect(await bar.evaluate(el => parseFloat(getComputedStyle(el).borderRadius)), 'next: полоска истории острая').toBeGreaterThan(0);
  }
  await page.keyboard.press('Escape');
  await page.goto(`/product/${PACK}`);
  const добавить = page.locator('.product-detail-card .add-btn');
  await готовККлику(добавить, 'карточка товара со страницы истории');
  await добавить.click();
  await page.goto('/cart');
  const line = page.locator('.cart-line-controls input');
  await expect(line, 'next: поле количества в корзине').toBeVisible();
  expect(await line.evaluate(el => parseFloat(getComputedStyle(el).borderRadius)), 'next: угол поля количества острый').toBeGreaterThan(0);
});

test('static: полоски историй и кнопки количества в корзине скруглены', async ({ page }) => {
  await page.goto(`${staticURL}/#catalog`);
  await page.locator('[data-tab="catalog"]').click();
  await page.locator('.story-bubble').first().click();
  await expect(page.locator('.stories-frame')).toBeVisible();
  const bars = page.locator('.story-bars span');
  expect(await bars.count(), 'static: полоски прогресса истории').toBeGreaterThanOrEqual(2);
  for (const bar of await bars.all()) {
    expect(await bar.evaluate(el => parseFloat(getComputedStyle(el).borderRadius)), 'static: полоска истории острая').toBeGreaterThan(0);
  }
  await page.keyboard.press('Escape');
  await addPlainItems(page);
  await page.locator('#header-cart-btn').click();
  const quantity = page.locator('.cart-quantity button').first();
  await expect(quantity, 'static: кнопка количества в корзине').toBeVisible();
  expect(await quantity.evaluate(el => parseFloat(getComputedStyle(el).borderRadius)), 'static: угол кнопки количества острый').toBeGreaterThan(0);
});

// Состояния, которые полный обход DOM пропускает: skip-link вне вьюпорта, пока его не открыли
// с клавиатуры, а обводка бургера живёт только под курсором.
// Заход без хэша обязателен: на `#catalog` Chrome передвигает старт последовательного фокуса на
// саму панель (panel.tabIndex = 0), и первая Tab уходит в историю, а не в skip-link.
test('скруглены состояния контролов вне основного обхода', async ({ page }) => {
  const surfaces = [
    ['next', '/', '.menu-toggle'],
    ['static', `${staticURL}/index.html`, '#menu-toggle'],
  ];
  for (const [label, url, toggleSelector] of surfaces) {
    await page.goto(url);
    await page.keyboard.press('Tab');
    const skip = page.locator('.skip-link');
    await expect(skip, `${label}: первая клавиша Tab ведёт не на skip-link`).toBeFocused();
    expect(await skip.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius)), `${label}: угол панели skip-link острый`).toBeGreaterThan(0.5);

    const toggle = page.locator(toggleSelector).first();
    await toggle.scrollIntoViewIfNeeded();
    await expect(toggle, `${label}: бургер меню не виден`).toBeVisible();
    await toggle.hover();
    expect(await toggle.evaluate((el) => getComputedStyle(el).borderTopWidth), `${label}: у бургера нет обводки при наведении`).not.toBe('0px');
    await expect(toggle, `${label}: обводка бургера при наведении прозрачна`).toHaveCSS('border-top-color', /^(?!rgba\(0, 0, 0, 0\)$)rgba?\(/);
    expect(await toggle.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius)), `${label}: угол обводки бургера острый`).toBeGreaterThan(0.5);
  }
});

// Встроенная 404 Next — английская и системным шрифтом. Своя страница обязана остаться русской,
// в бренд-стиле, с рабочими ссылками и кодом 404, иначе заглушка вернётся незаметно.
test('своя 404 остаётся русской, брендированной и отдаёт 404', async ({ page, baseURL }) => {
  const resp = await page.goto(`${baseURL}/net-takoy-stranitsy`);
  expect(resp?.status(), 'несуществующий путь должен отдавать 404').toBe(404);
  await expect(page.locator('h1').first()).toHaveText('Страница не найдена');
  expect(await page.title(), 'английская заглушка Next вернулась в заголовок').not.toContain('could not be found');
  const robots = await page.evaluate(() => document.querySelector('meta[name="robots"]')?.content ?? '');
  expect(robots, `на 404 нет noindex (content=«${robots}»)`).toContain('noindex');
  const links = page.locator('main a.btn-primary, main a.btn-secondary');
  expect(await links.count(), 'на 404 нет кнопок возврата в лавку').toBeGreaterThanOrEqual(2);
  const hrefs = await links.evaluateAll((els) => els.map((el) => el.getAttribute('href')));
  expect(hrefs, `ссылки 404 ведут не в лавку: ${hrefs}`).toEqual(['/catalog', '/']);
  const radius = await links.first().evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius));
  expect(radius, 'угол кнопки на 404 острый').toBeGreaterThan(0.5);
});

test('next: заголовки безопасности и мета главной не теряются', async ({ request, baseURL }) => {
  for (const path of ['/', '/api/products', '/net-takoy-stranitsy']) {
    const res = await request.get(`${baseURL}${path}`);
    const headers = res.headers();
    expect(headers['x-powered-by'], `${path}: светит X-Powered-By`).toBeUndefined();
    expect(headers['x-content-type-options'], `${path}: нет nosniff`).toBe('nosniff');
    expect(headers['referrer-policy'], `${path}: нет referrer-policy`).toBe('strict-origin-when-cross-origin');
    expect(headers['x-frame-options'], `${path}: нет защиты от фреймов`).toBe('DENY');
    expect(headers['permissions-policy'], `${path}: нет permissions-policy`).toContain('camera=()');
    expect(headers['strict-transport-security'], `${path}: нет HSTS`).toBe('max-age=31536000');
  }
  const html = await (await request.get(`${baseURL}/`)).text();
  expect(html).toContain('name="description"');
  expect(html).toContain('property="og:title"');
  expect(html).toMatch(/property="og:image" content="https?:\/\//);
  expect(html).toContain('name="theme-color" content="#5B2824"');
  expect(html).toContain('<html lang="ru"');

  // Карточка товара отдаёт собственные заголовок и описание: у части позиций прайс
  // не даёт описания, и превью в мессенджере не должно оставаться пустым.
  const bare = PRICED.find((product) => !product.description.trim()) ?? PRICED[0];
  const productHtml = await (await request.get(`${baseURL}/product/${bare.id}`)).text();
  expect(productHtml, 'в карточке товара нет собственного og:title').toContain(`property="og:title" content="${bare.title}"`);
  const ogDescription = (productHtml.match(/property="og:description" content="([^"]*)"/) || [])[1] ?? '';
  expect(ogDescription, `у карточки ${bare.id} пустой og:description`).not.toBe('');
  expect(productHtml, 'в карточке товара нет twitter-превью').toContain('name="twitter:card" content="summary_large_image"');
});

// Контролы измеряются в браузере, а не по тексту CSS: каскад и медиазапросы решают.
test('главные контролы обеих витрин совпадают по размеру, цвету и фокусу', async ({ page }) => {
  const read = () => page.evaluate(() => {
    const style = (sel, props) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const s = getComputedStyle(el);
      return Object.fromEntries(props.map((p) => [p, s[p]]));
    };
    const probe = document.createElement('button');
    probe.type = 'button';
    probe.textContent = 'фокус';
    probe.style.cssText = 'position:fixed;top:0;left:0;width:60px;height:40px';
    document.body.appendChild(probe);
    probe.focus();
    const matched = probe.matches(':focus-visible');
    const s = getComputedStyle(probe);
    const ring = { matched, width: s.outlineWidth, style: s.outlineStyle, offset: s.outlineOffset, color: s.outlineColor };
    probe.remove();
    return {
      add: style('.product-card .add-btn', ['minHeight', 'backgroundColor', 'fontSize', 'borderRadius']),
      primary: style('.btn-primary', ['minHeight', 'fontSize', 'borderRadius']),
      input: style('.form-input', ['minHeight', 'fontSize', 'borderRadius']),
      ring,
    };
  });
  const measured = {};
  for (const surface of ['next', 'static']) {
    await page.goto(surface === 'next' ? '/' : `${staticURL}/`);
    await page.keyboard.press('Tab');
    measured[surface] = await read();
  }
  for (const key of ['add', 'primary', 'input']) {
    expect(measured.next[key], `next: контрол ${key} не найден`).toBeTruthy();
    expect(measured.static[key], `static: контрол ${key} не найден`).toBeTruthy();
    expect(measured.static[key], `контрол ${key} расходится между витринами`).toEqual(measured.next[key]);
  }
  // Поле ввода не меньше 16px: иначе iOS приближает страницу при фокусе.
  expect(parseFloat(measured.static.input.fontSize), 'static: поле ввода вызывает автозум iOS').toBeGreaterThanOrEqual(16);
  expect(parseFloat(measured.static.input.minHeight), 'static: поле ввода ниже 48px').toBeGreaterThanOrEqual(48);
  expect(measured.next.ring.matched, 'next: кольцо фокуса не применилось').toBe(true);
  expect(measured.static.ring.matched, 'static: кольцо фокуса не применилось').toBe(true);
  expect(measured.static.ring, 'кольцо фокуса расходится между витринами').toEqual(measured.next.ring);
});

// Canonical наследовался от layout.tsx и превращал /catalog и все /product/* в копии
// главной. Проверяется ответ сервера, а не конфигурация: Next сливает metadata вниз по
// дереву маршрутов.
test('canonical каждой страницы указывает на неё саму', async ({ request, baseURL }) => {
  const canonicalOf = async (path) => {
    const html = await (await request.get(`${baseURL}${path}`)).text();
    const href = (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1];
    // Next отдаёт корневой адрес без слэша в конце: `https://хост` и `https://хост/` —
    // одна и та же страница. Сравниваем разрешённые URL, чужой адрес всё равно не пройдёт.
    return href ? new URL(href, baseURL).href : null;
  };
  for (const path of ['/', '/catalog', '/about']) {
    expect(await canonicalOf(path), `${path}: canonical ушёл на чужой адрес`).toBe(new URL(path, baseURL).href);
  }
  const sample = PRICED.find((product) => product.kind === 'piece') ?? PRICED[0];
  expect(await canonicalOf(`/product/${sample.id}`), 'карточка товара не ссылается на себя')
    .toBe(new URL(`/product/${sample.id}`, baseURL).href);

  // Приватное не индексируется и не должно притворяться канонической страницей.
  for (const path of ['/cart', '/admin']) {
    expect(await canonicalOf(path), `${path}: у noindex-страницы не должно быть canonical`).toBe(null);
  }
  // Заглушка 404 тоже не может быть канонической: иначе поиск склеивает все ошибки в одну страницу.
  expect(await canonicalOf('/net-takoy-stranitsy'), '404 отдаёт canonical').toBe(null);
});

// sitemap.ts и robots.ts собираются из SITE_URL и отдают живые адреса: проверка по
// ответу сервера, потому что конфиг и реальная выдача расходятся молча.
test('карта сайта обещает только открываемые и индексируемые адреса', async ({ request, baseURL }) => {
  const origin = new URL(baseURL).origin;
  const xml = await (await request.get(`${baseURL}/sitemap.xml`)).text();
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  expect(urls.length, 'карта сайта пуста').toBeGreaterThan(2);

  const forbidden = urls.filter((url) => /\/(admin|cart|api)\b|\/order\//.test(url));
  expect(forbidden, 'в карте сайта есть приватные адреса').toEqual([]);

  for (const url of urls.slice(0, 12)) {
    const response = await request.get(url);
    expect(response.status(), `${url}: адрес из карты сайта не открывается`).toBe(200);
  }

  const robots = await (await request.get(`${baseURL}/robots.txt`)).text();
  expect(robots, 'robots.txt не ссылается на карту этого сайта').toContain(`${origin}`);
  for (const privatePath of ['/admin', '/cart', '/order/', '/api/']) {
    expect(robots, `robots.txt не закрывает ${privatePath}`).toContain(`Disallow: ${privatePath}`);
  }
});

test('статическая витрина отдаёт один canonical на весь хеш-роутинг', async ({ request }) => {
  const html = await (await request.get(`${staticURL}/index.html`)).text();
  const links = html.match(/<link rel="canonical" href="([^"]+)"/g) || [];
  expect(links.length, 'canonical должен быть ровно один').toBe(1);
  expect(links[0]).toContain('href="https://');
});

// У site-v2 не было ни одной браузерной проверки: unit сверял прайс и артефакт, но саму
// витрину никто не открывал. Контракт минимальный: каталог строится, корзина открывается,
// скрипт не падает, страница уже вьюпорта и закрыта от индексации.
test('site-v2: каталог, корзина и мета второй витрины работают', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${staticURL}/site-v2/index.html`);
  await expect(page.locator('h1').first()).toBeVisible();
  await page.goto(`${staticURL}/site-v2/index.html#/catalog`);
  await expect(page.locator('#catalog .card').first()).toBeVisible();
  expect(await page.locator('#catalog .card').count(), 'каталог site-v2 пуст').toBeGreaterThan(60);
  const meta = await page.evaluate(() => ({
    robots: document.querySelector('meta[name="robots"]')?.content || '',
    canonical: document.querySelector('link[rel="canonical"]')?.href || '',
    og: document.querySelector('meta[property="og:image"]')?.content || '',
  }));
  expect(meta.robots, 'site-v2 открыт индексации').toContain('noindex');
  expect(meta.canonical, 'site-v2: canonical ушёл на чужой адрес').toBe('https://ssrjkk.github.io/our-jamon/site-v2/');
  expect(meta.og, 'site-v2: og:image не абсолютный').toBe('https://ssrjkk.github.io/our-jamon/site-v2/assets/brand/og-card.jpg');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    'site-v2 шире вьюпорта').toBeLessThanOrEqual(1);
  await page.locator('.cart-btn').click();
  await expect(page.locator('dialog.cart[open]')).toBeVisible();
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((item) => ({ id: item.id, impact: item.impact, nodes: item.nodes.length }))).toEqual([]);
  expect(errors, 'site-v2 уронил скрипт').toEqual([]);
});
