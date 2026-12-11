const { test, expect } = require('@playwright/test');

function staticSite(path) {
  if (!process.env.E2E_STATIC_URL) throw new Error('E2E_STATIC_URL is required');
  return new URL(path, process.env.E2E_STATIC_URL).href;
}

test('mobile v2 header starts above the hero and scrolls away after a viewport change', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'mobile header behavior');
  await page.goto(staticSite('/site-v2/index.html?utm_source=telegram'));
  await expect(page.locator('.head')).toHaveCSS('position', 'relative');
  expect(await page.evaluate(() => {
    const header = document.querySelector('.head').getBoundingClientRect();
    return Math.abs(header.bottom - document.querySelector('.hero').getBoundingClientRect().top) <= 1;
  })).toBe(true);
  await page.setViewportSize({ width: 390, height: 680 });
  await expect.poll(() => page.evaluate(() => {
    window.scrollTo(0, 360);
    return document.querySelector('.head').getBoundingClientRect().top;
  })).toBeLessThan(0);
  await page.goto(staticSite('/site-v2/index.html?utm_source=telegram#/catalog'));
  await expect(page.locator('[data-search]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    window.scrollTo(0, 600);
    return Math.round(document.querySelector('.catalog-bar').getBoundingClientRect().top);
  })).toBe(0);
});

test('legacy mobile cart and contact stay inside a smaller visible viewport', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'legacy cart capsule is mobile-only');
  // Emulate browser chrome shrinking the visual but not the layout viewport.
  await page.addInitScript(() => {
    const viewport = new EventTarget();
    Object.assign(viewport, { height: 800, scale: 1, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  });
  await page.goto(staticSite('/index.html?utm_source=telegram#catalog'));
  await page.locator('[data-action="add-to-cart"]:enabled:visible').first().click();
  await expect(page.locator('.mobile-bottom-bar')).toBeVisible();

  const positions = () => page.evaluate(() => {
    const cart = document.querySelector('.mobile-bottom-bar').getBoundingClientRect();
    const contact = document.querySelector('.contact-trigger').getBoundingClientRect();
    return {
      inset: Math.round(visualViewport.height + visualViewport.offsetTop - cart.bottom),
      gap: Math.round(cart.top - contact.bottom),
    };
  });
  await page.evaluate(() => {
    Object.assign(visualViewport, { height: innerHeight - 112, offsetTop: 28 });
    visualViewport.dispatchEvent(new Event('resize'));
  });
  await expect.poll(positions).toEqual({ inset: 14, gap: 15 });
  await page.evaluate(() => {
    Object.assign(visualViewport, { height: innerHeight, offsetTop: 0 });
    window.dispatchEvent(new Event('pageshow'));
  });
  await expect.poll(positions).toEqual({ inset: 14, gap: 15 });
});
