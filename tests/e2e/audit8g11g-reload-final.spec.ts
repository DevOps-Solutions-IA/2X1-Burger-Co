import { expect, test } from './fixtures/worker-auth';

// Worker fixture preserves the rotated session across successive tests.

test.describe('AUDIT-8G.1.1G: Protected Routes Reload', () => {
  test.setTimeout(60000);

  test('cash reload: no redirect, no error banner', async ({ page }) => {
    await page.goto('http://localhost/cash', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await expect(page.getByTestId('cash-page')).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(2000);

    // Verify cookie exists
    const cookies = await page.context().cookies('http://localhost/api/auth/refresh');
    const refreshCookie = cookies.find((c) => c.name === 'refresh_token');
    expect(refreshCookie).toBeDefined();

    // RELOAD
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('app-main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(3000);

    // Should NOT be on login
    expect(page.url()).not.toContain('/login');

    // No error banner
    const errorBanner = page.getByText('No pudimos cargar toda la operación de caja');
    await expect(errorBanner).toHaveCount(0, { timeout: 5000 });
  });

  test('dashboard reload: no redirect', async ({ page }) => {
    await page.goto('http://localhost/dashboard', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await expect(page.getByTestId('dashboard-page')).toBeVisible({ timeout: 15000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('app-main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(3000);
    expect(page.url()).not.toContain('/login');
  });

  test('tables reload: no redirect', async ({ page }) => {
    await page.goto('http://localhost/tables', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await expect(page.getByTestId('tables-page')).toBeVisible({ timeout: 15000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('app-main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(3000);
    expect(page.url()).not.toContain('/login');
  });

  test('pos reload: no redirect', async ({ page }) => {
    await page.goto('http://localhost/pos', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await expect(page.getByTestId('pos-page')).toBeVisible({ timeout: 15000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('app-main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(3000);
    expect(page.url()).not.toContain('/login');
  });

  test('settings reload: no redirect', async ({ page }) => {
    await page.goto('http://localhost/settings', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await expect(page.getByTestId('app-main').getByRole('heading', { name: 'Configuracion', exact: true })).toBeVisible({ timeout: 15000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('app-main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(3000);
    expect(page.url()).not.toContain('/login');
  });
});
