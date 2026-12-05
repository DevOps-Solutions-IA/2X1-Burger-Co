import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/worker-auth';

const screenshotsDir = path.join(
  process.cwd(),
  'infra/environments/staging/selfhosted-data/deployment-prep/screenshots/codex-pos-monolith-safe-split-1',
);

test.beforeAll(() => {
  mkdirSync(screenshotsDir, { recursive: true });
});

test.describe.configure({ retries: 0 });
test.setTimeout(150_000);

async function openPos(page: Page) {
  await page.goto('/pos', { waitUntil: 'domcontentloaded' });
  await expect(page, 'pos redirected to login').not.toHaveURL(/\/login/);
  await expect(page.getByTestId('pos-page')).toBeVisible({ timeout: 15000 });
}

async function ensureCashOpen(page: Page, accessToken: string) {
  const currentResponse = await page.request.get('/api/cash-register/current', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  expect(currentResponse.ok()).toBeTruthy();
  const currentCash = await currentResponse.json().catch(() => null);

  if (!currentCash) {
    const openResponse = await page.request.post('/api/cash-register/open', {
      headers: { Authorization: `Bearer ${accessToken}` },
      data: {
        openingAmount: 90000,
        notes: 'Apertura automática POS monolith split 1',
      },
    });
    expect([200, 201, 409]).toContain(openResponse.status());
  }
}

type SellableProduct = {
  id: string;
  code: string;
  kind: string;
  currentStock: string | number;
};

async function chooseAvailableProduct(page: Page, accessToken: string) {
  const response = await page.request.get('/api/products/sellable', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  expect(response.ok()).toBeTruthy();
  const products = (await response.json()) as SellableProduct[];
  const product = products.find(
    (item) => item.kind === 'DIRECT_STOCK' && Number(item.currentStock) > 5 && item.code.trim().length > 0,
  );
  expect(product, 'No hay producto de stock directo suficiente para validar POS split 1.').toBeTruthy();
  return product!;
}

async function assertNoTechnicalPlaceholders(page: Page) {
  const bodyText = (await page.locator('body').innerText()).trim();
  expect(bodyText).not.toMatch(/\bundefined\b|\bNaN\b/);
}

test('captures before reference for POS split 1', async ({ page }) => {
  if (process.env.POS_SPLIT1_SCREENSHOT_PHASE !== 'before') {
    return;
  }

  await openPos(page);
  await assertNoTechnicalPlaceholders(page);
  await page.screenshot({ path: path.join(screenshotsDir, '01-pos-overview-before-reference.png'), fullPage: true });
});

test('validates extracted cart, delivery and payment panels after refactor', async ({ page, workerAccessToken }) => {
  if (process.env.POS_SPLIT1_SCREENSHOT_PHASE === 'before') {
    return;
  }

  await ensureCashOpen(page, workerAccessToken);
  const product = await chooseAvailableProduct(page, workerAccessToken);
  const productCode = product.code.toLowerCase();
  const reportBeforeResponse = await page.request.get('/api/reports/operational', {
    headers: { Authorization: `Bearer ${workerAccessToken}` },
  });
  expect(reportBeforeResponse.ok()).toBe(true);
  const reportBefore = (await reportBeforeResponse.json()).sales as {
    itemsSold: number;
    byProduct: { productId: string; quantity: number; productName: string }[];
  };
  const beforeQuantity = Number(reportBefore.byProduct.find(row => row.productId === product.id)?.quantity ?? 0);
  // The global E2E order fixture belongs to a closed cash session and
  // must remain unchargeable. Create a real order in the current open cash.
  const created = await page.request.post('/api/orders', {
    headers: { Authorization: `Bearer ${workerAccessToken}` },
    data: { type: 'COUNTER', items: [{ productId: product.id, quantity: 1 }] },
  });
  expect(created.status(), 'real current-session order creation').toBe(201);
  const order = await created.json() as { id: string; number: string };

  await openPos(page);
  await page.screenshot({ path: path.join(screenshotsDir, '02-pos-overview-after.png'), fullPage: true });

  await expect(page.getByTestId('pos-search')).toBeVisible();
  await expect(page.getByTestId(`pos-product-${productCode}`)).toBeEnabled({ timeout: 15000 });
  await page.getByTestId(`pos-product-${productCode}`).click();
  await expect(page.getByTestId('pos-cart-panel')).toBeVisible();
  await expect(page.locator('[data-testid^="pos-cart-qty-"]').first()).toBeVisible();
  await page.getByTestId('pos-cart-panel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(screenshotsDir, '03-pos-cart-panel-after.png'), fullPage: true });

  await page.getByTestId('pos-delivery-mode').selectOption('DELIVERY');
  await expect(page.getByTestId('pos-delivery-panel')).toBeVisible();
  await page.getByTestId('pos-delivery-customer-name').fill(`Split POS ${Date.now().toString().slice(-6)}`);
  await page.getByTestId('pos-delivery-phone').fill(`316${Date.now().toString().slice(-7)}`);
  await page.getByTestId('pos-delivery-reference').fill('Condados de la Alborada');
  await page.getByTestId('pos-delivery-neighborhood').fill('Condados de la Alborada');
  await page.getByTestId('pos-delivery-panel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(screenshotsDir, '04-pos-delivery-panel-after.png'), fullPage: true });

  const firstOpenOrder = page.getByTestId(`order-card-${order.number.toLowerCase()}`);
  await expect(firstOpenOrder).toBeVisible({ timeout: 15000 });
  await firstOpenOrder.click();
  await expect(page.getByTestId('pos-payment-panel')).toBeVisible({ timeout: 15000 });
  await page.getByTestId('pos-payment-panel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(screenshotsDir, '05-pos-payment-panel-after.png'), fullPage: true });

  const checkoutButton = page.getByTestId('pos-checkout-order');
  await expect(checkoutButton).toBeVisible({ timeout: 15000 });
  await expect(checkoutButton).toBeEnabled({ timeout: 15000 });
  {
    const completedCheckout = page.waitForResponse(response =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === `/api/orders/${order.id}/checkout`);
    await checkoutButton.click();
    await expect(page.getByRole('heading', { name: 'Cobrar y cerrar' })).toBeVisible({ timeout: 15000 });
    await page.screenshot({ path: path.join(screenshotsDir, '07-pos-cancel-modal-centered.png'), fullPage: true });
    await page.getByRole('button', { name: 'Sí, cobrar y cerrar' }).click();
    const result = await completedCheckout;
    expect(result.status(), 'real checkout must succeed').toBe(201);
    const receipt = await result.json() as { sale: { id: string } };
    expect(receipt.sale.id).toBeTruthy();
    await expect(page.getByRole('button', { name: 'Imprimir' })).toBeVisible({ timeout: 20000 });
    // The real paid checkout must reconcile the topbar and every SKU detail.
    const expectedUnits = Number(reportBefore.itemsSold) + 1;
    await expect(page.getByTestId('topbar-items-sold')).toContainText(
      expectedUnits.toLocaleString('es-CO') + ' unidades vendidas en la jornada', { timeout: 15000 },
    );
    const desktopViewport = page.viewportSize();
    expect(desktopViewport).not.toBeNull();
    const compactTrigger = page.getByTestId('sale-counters-trigger');
    await expect(compactTrigger).toBeHidden();
    await page.setViewportSize({ width: 1024, height: 900 });
    await expect(compactTrigger).toBeVisible();
    await expect(compactTrigger).toContainText(expectedUnits.toLocaleString('es-CO') + ' unidades');
    await compactTrigger.click();
    const panel = page.getByTestId('sale-counters-panel');
    await expect(panel).toBeVisible();
    const soldRow = panel.getByTestId('sale-counter-row-' + product.id);
    await expect(soldRow.locator('.numeric-tabular')).toHaveText((beforeQuantity + 1).toLocaleString('es-CO'));
    for (const previous of reportBefore.byProduct) {
      if (previous.productId === product.id) continue;
      await expect(panel.getByTestId('sale-counter-row-' + previous.productId).locator('.numeric-tabular'))
        .toHaveText(Number(previous.quantity).toLocaleString('es-CO'));
    }
    const expectedProductCount = reportBefore.byProduct.length + (beforeQuantity === 0 ? 1 : 0);
    await expect(panel.locator('[data-testid^="sale-counter-row-"]')).toHaveCount(expectedProductCount);
    await panel.getByRole('button', { name: 'Cerrar detalle de ventas' }).click();
    await expect(panel).toBeHidden();
    await page.setViewportSize(desktopViewport!);
    await expect(page.getByTestId('topbar-items-sold')).toContainText(
      expectedUnits.toLocaleString('es-CO') + ' unidades vendidas en la jornada',
    );
    await page.screenshot({ path: path.join(screenshotsDir, '06-pos-checkout-success-after.png'), fullPage: true });
    await page.screenshot({ path: path.join(screenshotsDir, '08-pos-receipt-after.png'), fullPage: true });
  }

  await assertNoTechnicalPlaceholders(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openPos(page);
  await page.screenshot({ path: path.join(screenshotsDir, '09-pos-mobile-after.png'), fullPage: true });
  await page.setViewportSize({ width: 1366, height: 900 });
  await openPos(page);
  await page.screenshot({ path: path.join(screenshotsDir, '10-final-pos-summary.png'), fullPage: true });
});
