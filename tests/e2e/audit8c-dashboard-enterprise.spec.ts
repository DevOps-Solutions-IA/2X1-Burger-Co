import { expect, test } from '@playwright/test';

const BASE = 'http://localhost';
const SCREENSHOT_DIR = 'infra/environments/staging/selfhosted-data/deployment-prep/screenshots/audit-8c-dashboard-deepseek-enterprise-fix';

test.describe('AUDIT-8C: Dashboard Enterprise Fix', () => {
  test.setTimeout(60000);

  test('dashboard loads with enterprise redesign', async ({ page }) => {
    // Login
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await page.fill('[data-testid="login-email"]', 'admin@2x1burger.co');
    await page.fill('[data-testid="login-password"]', 'DevAdmin12345*');
    await page.click('[data-testid="login-submit"]');
    await page.waitForURL('**/dashboard', { timeout: 15000 });
    await expect(page.getByTestId('dashboard-page')).toBeVisible({ timeout: 15000 });

    // Screenshots at 3 viewports
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: `${SCREENSHOT_DIR}/desktop/dashboard-1440.png`, fullPage: true });

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.screenshot({ path: `${SCREENSHOT_DIR}/tablet/dashboard-1024.png`, fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${SCREENSHOT_DIR}/mobile/dashboard-390.png`, fullPage: true });

    // Verify OLD copy is gone
    await expect(page.getByText('Panel de operación')).toHaveCount(0);
    await expect(page.getByText('Pulso operativo')).toHaveCount(0);
    await expect(page.getByText('Productos con mejor salida')).toHaveCount(0);
    await expect(page.getByText('Actividad reciente')).toHaveCount(0);

    // Verify NEW copy is present
    await expect(page.getByTestId('dashboard-page')).toBeVisible();
    await expect(page.getByTestId('attention-tabs')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Estado del dia' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(2);
    await expect(page.getByText('Lo más vendido')).toBeVisible();
    await expect(page.getByText('Última actividad')).toBeVisible();

    // Verify greeting exists
    const greeting = page.getByText(/Buenos días|Buenas tardes|Buenas noches/);
    await expect(greeting.first()).toBeVisible();

    // Navigation is now consolidated in the approved sidebar.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByTestId('nav-pos')).toHaveAttribute('href', '/pos');
    await expect(page.getByTestId('nav-cash')).toHaveAttribute('href', '/cash');
    await expect(page.getByTestId('nav-inventory')).toHaveAttribute('href', '/inventory');

    // Verify KPIs
    await expect(page.getByText('Ventas hoy', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByText('Gastos', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByText('Utilidad neta', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  });
});
