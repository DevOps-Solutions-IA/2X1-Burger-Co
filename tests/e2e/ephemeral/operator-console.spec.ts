import { expect, test, type Page } from '@playwright/test';
import { captureBrowserErrors, expectAccessiblePage } from './accessibility';

function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for ephemeral UI tests.`);
  return value;
}

const email = requiredEnv('EPHEMERAL_ADMIN_EMAIL');
const password = requiredEnv('EPHEMERAL_ADMIN_PASSWORD');

async function login(page: Page) {
  if (new URL(page.url()).pathname !== '/login') {
    await page.goto('/login');
  }
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL((url) => url.pathname === '/dashboard', { timeout: 20_000 });
}

function watchOperatorFailures(page: Page) {
  const serverFailures: string[] = [];
  page.on('response', (response) => {
    if (response.status() >= 500) serverFailures.push(`${response.status()} ${response.url()}`);
  });
  const browserErrors = captureBrowserErrors(page);
  return () => {
    expect(serverFailures, 'No server-side 5xx responses during this operator scenario').toEqual([]);
    expect(browserErrors, 'No browser console, JavaScript or unexpected HTTP errors').toEqual([]);
  };
}

async function authenticatedOperator(page: Page) {
  const assertClean = watchOperatorFailures(page);
  await login(page);
  return assertClean;
}

const routes = [
  ['/dashboard', 'dashboard-page'],
  ['/cash', 'cash-page'],
  ['/pos', 'pos-page'],
  ['/deliveries', 'deliveries-queue-list'],
  ['/inventory', 'inventory-page'],
  ['/users', 'users-page'],
  ['/sofia', 'sofia-overview-page'],
  ['/sofia/performance', 'sofia-performance-page'],
  ['/sofia/validation', 'sofia-validation-page'],
  ['/sofia/conversations', 'sofia-conversations-page'],
  ['/sofia/safety', 'sofia-safety-page'],
  ['/sofia/whatsapp-qr', 'sofia-whatsapp-qr-page'],
  ['/sofia/crm', 'sofia-crm-overview-page'],
  ['/sofia/crm/customers', 'sofia-crm-customers-page'],
  ['/sofia/crm/pipeline', 'sofia-crm-pipeline-page'],
  ['/sofia/crm/segments', 'sofia-crm-segments-page'],
  ['/sofia/crm/campaigns', 'sofia-crm-campaigns-page'],
  ['/sofia/crm/tasks', 'sofia-crm-tasks-page'],
] as const;

test('operator rejects invalid credentials and keeps login accessible', async ({ page }) => {
  const serverFailures: string[] = [];
  page.on('response', (response) => {
    if (response.status() >= 500) serverFailures.push(`${response.status()} ${response.url()}`);
  });
  await page.goto('/login');
  await page.getByTestId('login-email').fill('no-access.e2e@invalid.local');
  await page.getByTestId('login-password').fill('incorrect-password');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('login-error')).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === '/login');
  await expectAccessiblePage(page);
  expect(serverFailures).toEqual([]);
});

for (const [route, testId] of routes) {
  test(`authenticated operator navigates safely to ${route}`, async ({ page }) => {
    const assertClean = await authenticatedOperator(page);
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL((url) => url.pathname === route);
    await expect(page.getByTestId(testId)).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('body')).not.toContainText('Application error');
    await expectAccessiblePage(page);
    assertClean();
  });
}

async function filteredCustomerDirectory(page: Page) {
  const assertClean = await authenticatedOperator(page);
  await page.goto('/sofia/customers', { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL((url) => url.pathname === '/sofia/crm/customers');
  await expect(page.getByTestId('sofia-crm-customers-page')).toBeVisible({ timeout: 20_000 });
  const customerSearch = page.getByRole('textbox', { name: 'Buscar clientes por nombre o identidad protegida' });
  await expect(customerSearch).toBeVisible();
  await customerSearch.fill('E2E Customer 360');
  const customerRow = page.getByTestId('sofia-crm-customer-row');
  await expect(customerRow).toHaveCount(1);
  await expect(customerRow).toContainText('*** *** 2399');
  await expect(customerRow).not.toContainText('+57');
  await expect(customerRow).not.toContainText('573000002399');
  return { customerRow, assertClean };
}

for (const width of [768, 1024, 1280, 390]) {
  test(`CRM directory masks protected identities and aligns visible content at ${width}px`, async ({ page }) => {
    const { customerRow, assertClean } = await filteredCustomerDirectory(page);
    const originalViewport = page.viewportSize();
    await page.setViewportSize({ width, height: 900 });
    await expect(customerRow.getByText('Activo', { exact: true })).toBeVisible();
    const columnLayout = await customerRow.evaluate((row) => {
      const card = row.closest('[data-testid="sofia-crm-customers-list"]');
      const header = card?.firstElementChild;
      if (!card || !header) throw new Error('CRM directory column headers are missing.');
      const cardRect = card.getBoundingClientRect();
      const visibleContent = Array.from(row.querySelectorAll('span, svg')).filter((element) => {
        const rect = element.getBoundingClientRect();
        return getComputedStyle(element).position !== 'absolute' && rect.width > 0 && rect.height > 0;
      });
      const headers = Array.from(header.children);
      const cells = Array.from(row.children).filter((cell) => {
        const style = getComputedStyle(cell);
        return style.display !== 'none' && style.position !== 'absolute';
      });
      const centers = cells.map((cell) => {
        const rect = cell.getBoundingClientRect();
        return rect.y + rect.height / 2;
      });
      return {
        count: cells.length,
        offsets: headers.map((heading, index) => {
          const cell = cells[index];
          return cell ? Math.abs(cell.getBoundingClientRect().x - heading.getBoundingClientRect().x) : Number.POSITIVE_INFINITY;
        }),
        verticalSpread: Math.max(...centers) - Math.min(...centers),
        overflow: [card, row, document.documentElement].map((element) => element.scrollWidth - element.clientWidth),
        clippedContent: visibleContent.filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.left < cardRect.left - 1 || rect.right > cardRect.right + 1;
        }).map((element) => element.textContent?.trim() || element.tagName),
      };
    });
    if (width >= 768) {
      expect(columnLayout.count).toBe(4);
      for (const offset of columnLayout.offsets) expect(offset).toBeLessThanOrEqual(1);
      expect(columnLayout.verticalSpread).toBeLessThanOrEqual(1);
    }
    for (const overflow of columnLayout.overflow) expect(overflow, `CRM overflow at ${width}px`).toBeLessThanOrEqual(1);
    expect(columnLayout.clippedContent, `CRM clipped content at ${width}px`).toEqual([]);
    await expectAccessiblePage(page);
    if (originalViewport) await page.setViewportSize(originalViewport);
    await expectAccessiblePage(page);
    assertClean();
  });
}

test('CRM customer details preserve identity masking and return to the filtered directory', async ({ page }) => {
  const { customerRow, assertClean } = await filteredCustomerDirectory(page);
  await customerRow.click();
  await expect(page.getByTestId('sofia-customer360-page')).toBeVisible();
  const backToCustomers = page.getByTestId('sofia-customer360-back-link');
  await expect(backToCustomers).toHaveAttribute('href', '/sofia/crm/customers');
  await backToCustomers.click();
  await expect(page).toHaveURL((url) => url.pathname === '/sofia/crm/customers');
  await expect(page.getByTestId('sofia-crm-customer-row').filter({ hasText: 'E2E Customer 360' })).toBeVisible();
  assertClean();
});

test('operator logout revokes access to the dashboard', async ({ page }) => {
  const assertClean = await authenticatedOperator(page);
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/login', { timeout: 15_000 });
  await page.goto('/dashboard');
  await expect(page).toHaveURL((url) => url.pathname === '/login', { timeout: 15_000 });
  assertClean();
});
