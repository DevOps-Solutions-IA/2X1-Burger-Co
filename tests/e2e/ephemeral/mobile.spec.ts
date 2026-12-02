import { expect, test } from '@playwright/test';
import { captureBrowserErrors, expectAccessiblePage } from './accessibility';

test('mobile login and dashboard do not overflow horizontally', async ({ page }) => {
  const browserErrors = captureBrowserErrors(page);
  await page.goto('/login');
  await page.getByTestId('login-email').fill(process.env.EPHEMERAL_ADMIN_EMAIL!);
  await page.getByTestId('login-password').fill(process.env.EPHEMERAL_ADMIN_PASSWORD!);
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20_000 });
  const dimensions = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.width + 1);
  await expect(page.getByTestId('dashboard-page')).toBeVisible();
  await expectAccessiblePage(page);

  await page.goto('/sofia/customers');
  await expect(page).toHaveURL(/\/sofia\/crm\/customers$/);
  await expect(page.getByTestId('sofia-crm-customers-page')).toBeVisible({ timeout: 20_000 });
  const crmDimensions = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(crmDimensions.scrollWidth).toBeLessThanOrEqual(crmDimensions.width + 1);
  await expectAccessiblePage(page);
  expect(browserErrors).toEqual([]);
});

test('responsive operational workspaces retain navigation and core controls across phone, tablet and desktop widths', async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  const browserErrors = captureBrowserErrors(page);
  await page.goto('/login');
  await page.getByTestId('login-email').fill(process.env.EPHEMERAL_ADMIN_EMAIL!);
  await page.getByTestId('login-password').fill(process.env.EPHEMERAL_ADMIN_PASSWORD!);
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20_000 });
  const viewports = [
    { width: 360, height: 800 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1280, height: 800 },
    { width: 1536, height: 864 },
  ];
  const routes = [
    ['/dashboard', 'dashboard-page'],
    ['/pos', 'pos-page'],
    ['/tables', 'tables-page'],
    ['/cash', 'cash-page'],
    ['/deliveries', 'deliveries-workspace'],
    ['/inventory', 'inventory-page'],
  ] as const;
  const menu = page.getByRole('button', { name: /menú de navegación/ });
  const nav = page.locator('#primary-navigation');
  const results: Array<{ width: number; height: number; route: string; scrollWidth: number; clientWidth: number; rootOverflow: number; insideMain: boolean }> = [];
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.goto('/dashboard');
    await expect(page.getByTestId('dashboard-page')).toBeVisible();
    if (viewport.width < 1280) {
      await expect(menu).toBeVisible();
      await expect(nav).toBeHidden();
      await menu.click();
      await expect(nav).toBeVisible();
      await expect(menu).toHaveAttribute('aria-expanded', 'true');
      const posLink = page.getByTestId('nav-pos');
      await expect(posLink).toBeVisible();
      expect((await posLink.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await posLink.click();
      await expect(page.getByTestId('pos-page')).toBeVisible();
      await expect(nav).toBeHidden();
      await expect(menu).toHaveAttribute('aria-expanded', 'false');
    } else {
      await expect(menu).toBeHidden();
      await expect(nav).toBeVisible();
    }
    for (const [route, marker] of routes) {
      await page.goto(route);
      await expect(page.getByTestId(marker)).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('app-main')).toBeVisible();
      const dimensions = await page.getByTestId(marker).evaluate((node) => {
        const main = document.getElementById('main-content')!;
        const rect = node.getBoundingClientRect();
        const bounds = main.getBoundingClientRect();
        return {
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          insideMain: rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1,
          rootOverflow: node.scrollWidth - node.clientWidth,
        };
      });
      results.push({ ...viewport, route, ...dimensions });
      expect.soft(dimensions.scrollWidth, viewport.width + ' ' + route + ' document overflow').toBeLessThanOrEqual(dimensions.clientWidth + 1);
      expect.soft(dimensions.insideMain, viewport.width + ' ' + route + ' outside workspace').toBe(true);
      expect.soft(dimensions.rootOverflow, viewport.width + ' ' + route + ' workspace overflow').toBeLessThanOrEqual(1);
      if (route === '/cash' && viewport.width < 768) {
        const strip = page.getByLabel('Resumen de caja', { exact: true });
        await expect(strip).toBeVisible();
        await expect(strip.locator('dt')).toHaveCount(4);
        await expect(strip.locator('dd')).toHaveCount(4);
        const clipped = await strip.evaluate(node => Array.from(node.querySelectorAll(':scope > div')).flatMap(card => {
          const bounds = card.getBoundingClientRect();
          return Array.from(card.querySelectorAll('dt, dd')).filter(value => {
            const rect = value.getBoundingClientRect();
            return rect.width <= 0 || rect.height <= 0 || rect.left < bounds.left - 1 || rect.right > bounds.right + 1 || value.scrollWidth > value.clientWidth + 1 || value.scrollHeight > value.clientHeight + 1;
          }).map(value => value.textContent);
        }));
        expect.soft(clipped, viewport.width + ' cash KPI clipping').toEqual([]);
      }
      if (route === '/pos') {
        await expect(page.getByTestId('pos-search')).toBeVisible();
        await page.getByTestId('pos-delivery-mode').scrollIntoViewIfNeeded();
        await expect(page.getByTestId('pos-delivery-mode')).toBeInViewport();
      }
    }
  }
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto('/dashboard');
  await menu.click();
  await expect(nav).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(menu).toBeHidden();
  await expect(nav).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('');
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(nav).toBeHidden();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await testInfo.attach('responsive-matrix', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
  expect(browserErrors).toEqual([]);
});
