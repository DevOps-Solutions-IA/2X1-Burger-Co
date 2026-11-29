import { expect, isolatedSessionTest as test } from './fixtures/worker-auth';
import { assertRetiredCashReceipt, assertPosReceiptDegraded } from './fixtures/receipt-degraded';

const protectedRoutes = ['/deliveries', '/settings', '/tables'];
const publicStaffRoutes = ['/waiter/login', '/delivery/login'];

async function gotoProtected(page: import('@playwright/test').Page, route: string) {
  await page.goto(route, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('app-main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15000 });
  expect(new URL(page.url()).pathname).toBe(route);
  await expect(page.getByTestId('login-email')).toHaveCount(0);
}

test.describe('SYS-2: secondary operational modules coverage', () => {
  test.setTimeout(90000);

  test('admin secondary routes load and reload without logout', async ({ page }) => {
    const failedRequests: string[] = [];

    page.on('requestfailed', (request) => {
      const failure = request.failure()?.errorText ?? 'unknown';
      if (request.url().includes('/api/') && failure !== 'net::ERR_ABORTED') {
        failedRequests.push(`${request.method()} ${request.url()} -> ${failure}`);
      }
    });

    for (const route of protectedRoutes) {
      await gotoProtected(page, route);
      await expect(page.locator('main')).toBeVisible({ timeout: 15000 });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('app-main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15000 });
      expect(new URL(page.url()).pathname).toBe(route);
      await expect(page.getByTestId('login-email')).toHaveCount(0);
    }

    expect(failedRequests, `failed API requests:\n${failedRequests.join('\n')}`).toEqual([]);
  });

  test('waiter and delivery login surfaces remain reachable without admin logout side effects', async ({ browser, baseURL, page: admin }) => {
    await gotoProtected(admin, '/dashboard');
    const context = await browser.newContext({ baseURL: baseURL ?? 'http://localhost', storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    try {
      for (const route of publicStaffRoutes) {
        await page.goto(route, { waitUntil: 'domcontentloaded' });
        await expect(page).toHaveURL(new RegExp(route.replace('/', '\\/')));
        await expect(page.locator('main, form').first()).toBeVisible({ timeout: 15000 });
      }
    } finally {
      await context.close();
    }
    await admin.reload({ waitUntil: 'domcontentloaded' });
    await expect(admin.getByTestId('dashboard-page')).toBeVisible({ timeout: 15000 });
    await expect(admin).toHaveURL(/\/dashboard\/?$/);
  });

  test('WhatsApp unavailable is treated as operational state, not auth failure', async ({ page, workerAccessToken }) => {
    await page.route('**/api/sales**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'sys2-secondary-whatsapp',
            number: 'SYS2-WA',
            status: 'PAID',
            soldAt: new Date().toISOString(),
            channel: 'MOSTRADOR',
            tableLabel: null,
            deliveryReference: null,
            customerName: 'Cliente WhatsApp SYS-2',
            customerPhone: '3001234567',
            notes: null,
            total: 12000,
            subtotal: 12000,
            items: [
              {
                quantity: 1,
                unitPrice: 12000,
                totalPrice: 12000,
                product: { name: 'Producto SYS-2' },
              },
            ],
            conversion: null,
          },
        ]),
      });
    });
    await page.route('**/api/whatsapp/session', async (route) => {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'WhatsApp no conectado' }),
      });
    });

    await gotoProtected(page, '/cash');
    await assertRetiredCashReceipt(page);
    await assertPosReceiptDegraded(page, workerAccessToken, 409);
  });
});
