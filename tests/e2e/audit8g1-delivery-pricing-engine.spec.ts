import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures/worker-auth';

const screenshotRoot = path.join(
  process.cwd(),
  'infra/environments/staging/selfhosted-data/deployment-prep/screenshots/audit-8g1-delivery-pricing-engine',
);

test.beforeAll(() => {
  mkdirSync(screenshotRoot, { recursive: true });
});

test.describe.configure({ retries: 0 });
test.setTimeout(60000);

test('8G.1: POS loads', async ({ page }) => {
  await page.goto('http://localhost/pos', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await expect(page.getByTestId('pos-page')).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(2000);
  await expect(page.getByTestId('pos-search')).toBeVisible({ timeout: 10000 });
  await page.screenshot({ path: `${screenshotRoot}/01-pos-delivery-local-free-condados.png`, fullPage: true });
});

test('8G.1: real backend confirms local free delivery estimate', async ({ request, workerAccessToken }) => {
  const response = await request.post('/api/delivery-pricing/estimate', {
    headers: { Authorization: 'Bearer ' + workerAccessToken },
    data: { orderSubtotal: 25000, addressText: 'Condados de la Alborada' },
  });
  expect(response.status()).toBe(200);
  const result = await response.json();
  expect(result.pricingStatus).toBe('LOCAL_FREE');
  expect(result.finalFee).toBe(0);
  expect(result.requiresManualQuote).toBe(false);
});

test('8G.1: cash has no error banner', async ({ page }) => {
  await page.goto('http://localhost/cash', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await expect(page.getByTestId('cash-page')).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(2000);
  const errorBanner = page.getByText('No pudimos cargar toda la operación de caja');
  await expect(errorBanner).toHaveCount(0, { timeout: 5000 });
  await page.screenshot({ path: `${screenshotRoot}/08-cash-delivery-fee-included.png`, fullPage: true });
});

test('8G.1: settings page loads', async ({ page }) => {
  await page.goto('http://localhost/settings', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await expect(page.getByTestId('app-main').getByRole('heading', { name: 'Configuracion', exact: true })).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${screenshotRoot}/09-settings-origin-pending-or-configured.png`, fullPage: true });
});

test('8G.1: mobile responsive', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://localhost/pos', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await expect(page.getByTestId('pos-page')).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(2);
  await page.screenshot({ path: `${screenshotRoot}/10-mobile-390x844.png`, fullPage: true });
});
