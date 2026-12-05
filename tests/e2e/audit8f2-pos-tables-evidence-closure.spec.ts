import { expect, test } from '@playwright/test';

const BASE = 'http://localhost';
const DIR = 'infra/environments/staging/selfhosted-data/deployment-prep/screenshots/audit-8f2-pos-tables-evidence-closure';

test.describe('AUDIT-8F.2: POS + Tables Evidence', () => {
  test.setTimeout(120000);

  test('POS: save then clean workspace', async ({ page }) => {
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await page.fill('[data-testid="login-email"]', 'admin@2x1burger.co');
    await page.fill('[data-testid="login-password"]', 'DevAdmin12345*');
    await page.click('[data-testid="login-submit"]');
    await page.waitForURL('**/dashboard', { timeout: 15000 });

    // Establish an open cash session through the real UI before saving.
    // Route the real request without browser caching and select only the cash document's read.
    await page.route('**/api/cash-register/current', route => route.continue());
    const cashRead = page.waitForResponse(r =>
      r.request().method() === 'GET' &&
      new URL(r.url()).pathname === '/api/cash-register/current' &&
      new URL(r.request().headers().referer ?? BASE).pathname === '/cash' &&
      r.status() === 200).then(r => r.json() as Promise<{ id: string; status: string } | null>);
    await page.goto('/cash', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('cash-page')).toBeVisible();
    const current = await cashRead;
    await page.unroute('**/api/cash-register/current');
    if (current === null) {
      const open = page.getByTestId('cash-open-submit');
      await expect(open).toBeVisible();
      await page.getByTestId('cash-open-amount').fill('100000');
      await expect(open).toBeEnabled();
      const opening = page.waitForResponse(r =>
        r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/cash-register/open');
      await open.click();
      const result = await opening;
      expect(result.status()).toBe(201);
      const session = await result.json() as { id: string; status: string };
      expect(session.id).toBeTruthy();
      expect(session.status).toBe('OPEN');
    } else {
      expect(current.id).toBeTruthy();
      expect(current.status).toBe('OPEN');
    }
    await expect(page.getByText('Caja abierta', { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 15000 });
    // Go to POS
    await page.goto(`${BASE}/pos`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await expect(page.getByTestId('pos-page')).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${DIR}/01-pos-before-save.png`, fullPage: true });

    // Verify POS loaded
    await expect(page.locator('h2:has-text("Carta")')).toBeVisible({ timeout: 5000 });

    // Click first product to add to cart
    await page.getByTestId('pos-delivery-mode').selectOption('COUNTER');
    const firstProduct = page.locator('button[data-testid^="pos-product-"]:enabled').first();
    await expect(firstProduct).toBeVisible();
    await firstProduct.click();
    await expect(page.getByTestId('pos-cart-panel')).toBeVisible();

    // Save a real order and confirm the resulting order card.
    const saveBtn = page.getByTestId('pos-delivery-save');
    await expect(saveBtn).toBeEnabled();
    const responsePromise = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders');
    await saveBtn.click();
    const response = await responsePromise;
    expect(response.status()).toBe(201);
    const order = await response.json() as { number: string };
    await expect(page.getByTestId('order-card-' + order.number.toLowerCase())).toBeVisible();
    await expect(page.locator('[data-testid^="pos-cart-qty-"]')).toHaveCount(0);

    await page.screenshot({ path: `${DIR}/02-pos-after-save-clean.png`, fullPage: true });

    // Check open orders section
    const openOrders = page.getByTestId('pos-open-orders').getByRole('heading', { name: 'Pedidos abiertos', exact: true });
    await expect(openOrders).toBeVisible({ timeout: 5000 });
    await page.screenshot({ path: `${DIR}/03-pos-open-orders-after-save.png`, fullPage: true });
  });

  test('Tables: premium UI loads', async ({ page }) => {
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await page.fill('[data-testid="login-email"]', 'admin@2x1burger.co');
    await page.fill('[data-testid="login-password"]', 'DevAdmin12345*');
    await page.click('[data-testid="login-submit"]');
    await page.waitForURL('**/dashboard', { timeout: 15000 });

    // Go to Tables
    await page.goto(`${BASE}/tables`, { waitUntil: 'networkidle', timeout: 20000 });
    await page.waitForTimeout(1500);

    // Screenshots at 3 viewports
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: `${DIR}/09-tables-premium-desktop-1440x900.png`, fullPage: true });

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.screenshot({ path: `${DIR}/10-tables-premium-tablet-1024x768.png`, fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${DIR}/11-tables-premium-mobile-390x844.png`, fullPage: true });

    // Back to desktop for content checks
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await expect(page.getByTestId('tables-page')).toBeVisible({ timeout: 15000 });

    // Verify new copy
    await expect(page.getByTestId('tables-page').getByRole('heading', { name: 'Mesas', exact: true })).toBeVisible({ timeout: 5000 });

    // Verify old copy is gone
    await expect(page.getByText('Mesas y ocupación')).toHaveCount(0);

    // Card state screenshot
    await page.screenshot({ path: `${DIR}/12-tables-card-state.png`, fullPage: true });
  });

  test('Mobile: POS no overflow', async ({ page }) => {
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await page.fill('[data-testid="login-email"]', 'admin@2x1burger.co');
    await page.fill('[data-testid="login-password"]', 'DevAdmin12345*');
    await page.click('[data-testid="login-submit"]');
    await page.waitForURL('**/dashboard', { timeout: 15000 });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/pos`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await expect(page.getByTestId('pos-page')).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${DIR}/08-pos-mobile-390x844.png`, fullPage: true });

    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(2);

    // No critical errors
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('favicon')) errors.push(msg.text());
    });
    await page.waitForTimeout(1000);
    expect(errors.length).toBeLessThanOrEqual(5);
  });
});
