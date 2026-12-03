import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { observeNativePdfBlobs, clearObservedPdf, readActualOpenedPdf, extractPdfKitContent } from './fixtures/pdf-observer';

async function login(page: Page) {
  await loginAs(page, 'admin@2x1burger.co', 'DevAdmin12345*');
}

async function loginAs(
  page: Page,
  email: string,
  password: string,
  expectedPath = '/dashboard',
  expectedHeading = 'Panel de operación',
) {
  await page.goto('/login');
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.getByTestId('login-submit').click();

    try {
      await expect(page).toHaveURL(new RegExp(`${expectedPath.replace('/', '\\/')}\\/?$`), {
        timeout: 8000,
      });
      if (expectedPath === '/dashboard') {
        await expect(page.getByTestId('dashboard-page')).toBeVisible();
        await expect(page.getByTestId('dashboard-page').getByRole('heading', { level: 1 })).toBeVisible();
      } else {
        await expect(page.getByRole('heading', { name: expectedHeading })).toBeVisible();
      }
      return;
    } catch (error) {
      if (attempt === 1) {
        throw error;
      }

      await page.waitForTimeout(1500);
    }
  }
}

async function loginAsWaiter(
  page: Page,
  name: string,
  accessCode: string,
  expectedPath = '/waiter',
  expectedHeading = name,
) {
  await page.goto('/waiter/login');
  await page.getByTestId('waiter-login-name').fill(name);
  await page.getByTestId('waiter-login-code').fill(accessCode);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.getByTestId('waiter-login-submit').click();

    try {
      await expect(page).toHaveURL(new RegExp(`${expectedPath.replace('/', '\\/')}\\/?$`), {
        timeout: 8000,
      });
      if (expectedPath === '/dashboard') {
        await expect(page.getByTestId('dashboard-page')).toBeVisible();
        await expect(page.getByTestId('dashboard-page').getByRole('heading', { level: 1 })).toBeVisible();
      } else {
        await expect(page.getByRole('heading', { name: expectedHeading })).toBeVisible();
      }
      return;
    } catch (error) {
      if (attempt === 1) {
        throw error;
      }

      await page.waitForTimeout(1500);
    }
  }
}

async function loginAsDelivery(
  page: Page,
  name: string,
  accessCode: string,
  expectedPath = '/delivery',
  expectedHeading = 'Panel de domiciliarios',
) {
  await page.goto('/delivery/login');
  await page.getByTestId('delivery-login-name').fill(name);
  await page.getByTestId('delivery-login-code').fill(accessCode);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.getByTestId('delivery-login-submit').click();

    try {
      await expect(page).toHaveURL(new RegExp(`${expectedPath.replace('/', '\\/')}\\/?$`), {
        timeout: 8000,
      });
      if (expectedPath === '/dashboard') {
        await expect(page.getByTestId('dashboard-page')).toBeVisible();
        await expect(page.getByTestId('dashboard-page').getByRole('heading', { level: 1 })).toBeVisible();
      } else {
        await expect(page.getByRole('heading', { name: expectedHeading })).toBeVisible();
      }
      return;
    } catch (error) {
      if (attempt === 1) {
        throw error;
      }

      await page.waitForTimeout(1500);
    }
  }
}

async function resetSession(page: Page) {
  await page.context().clearCookies();
  await page.evaluate(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
}

async function ensureCashOpen(page: Page) {
  await page.goto('/cash');
  await expect(page.getByRole('heading', { name: /Abrir caja|Caja operativa/ })).toBeVisible();

  if (await page.getByTestId('cash-open-amount').isVisible({ timeout: 1500 }).catch(() => false)) {
    await page.getByTestId('cash-open-amount').fill('80000');
    await page.getByTestId('cash-open-submit').click();
    await expect(page.getByRole('heading', { name: 'Caja operativa', exact: true })).toBeVisible({
      timeout: 10000,
    });
    return;
  }

  await expect(page.getByRole('heading', { name: 'Caja operativa', exact: true })).toBeVisible();
}

// Wait for both authoritative order projections, not a transient empty DOM.
async function readPosOrders(page: Page, navigate: () => Promise<unknown>) {
  const active = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === 'GET' && url.pathname === '/api/orders' && url.searchParams.get('activeOnly') === 'true' && response.ok();
  });
  const paid = page.waitForResponse(response => response.request().method() === 'GET' &&
    new URL(response.url()).pathname === '/api/orders/pos-pending-service' && response.ok());
  await navigate();
  const [activeResponse, paidResponse] = await Promise.all([active, paid]);
  await expect(page.getByTestId('pos-page')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pedidos abiertos', exact: true })).toBeVisible();
  type Order = { id: string; number: string; status: string; type: 'COUNTER' | 'TAKEAWAY' | 'DINE_IN' | 'DELIVERY'; servedAt?: string | null };
  const activeOrders = await activeResponse.json() as Order[];
  const paidOrders = await paidResponse.json() as Order[];
  expect(Array.isArray(activeOrders)).toBe(true);
  expect(Array.isArray(paidOrders)).toBe(true);
  const byId = new Map(activeOrders.map(order => [order.id, order]));
  for (const order of paidOrders) {
    if (order.status === 'PAID' && !order.servedAt) byId.set(order.id, order);
  }
  await expect(page.getByTestId('pos-open-orders').locator('[data-testid^="order-card-"]')).toHaveCount(byId.size);
  return [...byId.values()];
}

async function clearActiveOrders(page: Page) {
  let orders = await readPosOrders(page, () => page.goto('/pos'));
  const panel = page.getByTestId('pos-open-orders');
  // The paid-service projection intentionally shares the order list. A paid order
  // must be served, never cancelled or charged again, while preparing this test.
  for (const order of [...orders]) {
    const detailResponse = order.status === 'PAID' ? page.waitForResponse(response =>
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/api/orders/' + order.id) : null;
    await panel.getByTestId('order-card-' + order.number.toLowerCase()).click();
    if (order.status === 'PAID') {
      const selectedResponse = await detailResponse!;
      expect(selectedResponse.status()).toBe(200);
      expect(await selectedResponse.json()).toMatchObject({
        id: order.id, number: order.number, status: 'PAID', type: order.type,
      });
      const details = page.getByTestId('pos-paid-order-details');
      const isCounter = order.type === 'COUNTER' || order.type === 'TAKEAWAY';
      await expect(details.getByRole('heading', {
        name: isCounter ? 'Mostrador' : order.number, exact: true,
      })).toBeVisible();
      if (isCounter) {
        await expect(details).not.toContainText(order.number);
      } else {
        await expect(details).toContainText(order.number);
      }
      await expect(details).toContainText('Solo lectura. El cobro y los productos no se modifican al servir.');
      const service = details.getByRole('button', { name: 'SERVIDA', exact: true });
      await expect(service).toBeEnabled();
      const transition = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/orders/' + order.id + '/kitchen-transition');
      await service.click();
      const response = await transition;
      expect(response.status()).toBe(201);
      const result = await response.json();
      expect(result.id).toBe(order.id);
      expect(result.status).toBe('PAID');
      expect(result.servedAt).toBeTruthy();
      await expect(details.getByRole('status').filter({ hasText: 'Servida' })).toBeVisible();
      await details.getByRole('button', { name: 'Volver', exact: true }).click();
    } else {
      const cancel = page.getByRole('button', { name: 'Cancelar pedido', exact: true });
      await expect(cancel).toBeVisible();
      await cancel.click();
      const transition = page.waitForResponse(response => response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname === '/api/orders/' + order.id);
      await page.getByRole('button', { name: 'Sí, cancelar comanda', exact: true }).click();
      const response = await transition;
      expect(response.status()).toBe(200);
      expect((await response.json()).status).toBe('CANCELLED');
    }
    await expect(panel.getByTestId('order-card-' + order.number.toLowerCase())).toHaveCount(0);
    const previousCount = orders.length;
    orders = await readPosOrders(page, () => page.reload());
    expect(orders).toHaveLength(previousCount - 1);
    expect(orders.some(candidate => candidate.id === order.id)).toBe(false);
  }
  expect(orders).toHaveLength(0);
  await expect(panel.getByText('No hay pedidos abiertos ahora.', { exact: true })).toBeVisible();
}

async function checkoutCashOrder(page: Page, orderId: string) {
  const panel = page.getByTestId('pos-payment-panel');
  await expect(panel).toBeVisible();
  const method = panel.getByRole('combobox');
  await expect(method).toHaveCount(1);
  await method.selectOption({ label: 'Efectivo' });
  await expect(method.locator('option:checked')).toHaveText('Efectivo');
  const applied = panel.getByText('Aplicado', { exact: true }).locator('..').getByRole('textbox');
  const amount = Number((await applied.inputValue()).replace(/\./g, '').replace(',', '.'));
  expect(amount).toBeGreaterThan(0);
  await expect(page.getByText('Diferencia', { exact: true }).locator('..')).toContainText('COP 0');
  await expect(page.getByTestId('pos-checkout-order')).toBeEnabled();
  const checkout = page.waitForResponse(response =>
    response.request().method() === 'POST' &&
    new URL(response.url()).pathname === '/api/orders/' + orderId + '/checkout');
  await page.getByTestId('pos-checkout-order').click();
  await page.getByRole('button', { name: 'Sí, cobrar y cerrar', exact: true }).click();
  const response = await checkout;
  expect(response.status()).toBe(201);
  const receipt = await response.json() as { sale: { id: string } };
  expect(receipt.sale.id).toBeTruthy();
  await expect(page.getByRole('button', { name: 'Imprimir', exact: true })).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('pos-cart-panel').locator('[data-testid^="pos-cart-qty-"]')).toHaveCount(0);
}

type CashReportPdfSnapshot = {
  journey: { status: string };
  sales: { total: number; count: number };
  cash: { expectedAmount: number; actualAmount: number | null; difference: number | null;
    physical?: { expectedPhysicalCash: number; countedPhysicalCash: number | null; cashDifference: number | null } };
};

function assertCashReportPdf(bytes: Buffer, snapshot: CashReportPdfSnapshot, status: 'Abierta' | 'Cerrada') {
  const text = extractPdfKitContent(bytes).text;
  const compact = text.replace(/\s+/g, '');
  const money = (value: number) => {
    expect(Number.isFinite(value)).toBe(true);
    return new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', minimumFractionDigits: 0,
      maximumFractionDigits: 2 }).format(value).replace(/\s+/g, '');
  };
  expect(text).toContain('CIERRE DE CAJA');
  expect(text).toContain('| ' + status);
  expect(text).toContain('Subtotal productos');
  expect(text).toContain('Observaciones de cierre');
  expect(compact).toContain('VENTASREGISTRADAS' + money(snapshot.sales.total));
  expect(compact).toContain('OPERACIONES' + snapshot.sales.count.toLocaleString('es-CO'));
  expect(compact).toContain('Efectivoesperado' + money(snapshot.cash.physical?.expectedPhysicalCash ?? snapshot.cash.expectedAmount));
  const counted = snapshot.cash.physical ? snapshot.cash.physical.countedPhysicalCash : snapshot.cash.actualAmount;
  const difference = snapshot.cash.physical ? snapshot.cash.physical.cashDifference : snapshot.cash.difference;
  if (status === 'Cerrada') {
    expect(typeof counted).toBe('number');
    expect(typeof difference).toBe('number');
    expect(text).toContain('Cierre:');
    expect(compact).toContain('Efectivocontado' + money(counted!));
    expect(compact).toContain('Diferenciadeefectivo' + money(difference!));
  } else {
    expect(counted).toBeNull();
    expect(compact).toContain('EfectivocontadoSinconteo');
    expect(compact).toContain('DiferenciadeefectivoPendientedeconteo');
  }
}

test.describe.serial('Operational flows', () => {
  let closedCash: { id: string; openedAt: string; closedAt: string; dailyClosure: { id: string } };

  test('admin can login and access protected dashboard', async ({ page }) => {
    await login(page);
    await expect(page.getByText('Caja', { exact: true }).first()).toBeVisible();
  });

  test('sidebar navigation exposes core modules', async ({ page }) => {
    await login(page);
    await page.getByTestId('nav-products').click();
    await expect(page.getByRole('heading', { name: 'Productos' })).toBeVisible();
    await page.getByTestId('nav-tables').click();
    await expect(page.getByRole('heading', { name: 'Mesas', exact: true })).toBeVisible();
    await page.getByTestId('nav-reports').click();
    await expect(page.getByRole('heading', { name: 'Reportes', exact: true })).toBeVisible();
  });

  test('cash can be opened from the frontend', async ({ page }) => {
    await login(page);
    await ensureCashOpen(page);
  });

  test('waiter can create a table order from the dedicated module', async ({ page }) => {
    await login(page);
    await ensureCashOpen(page);
    await resetSession(page);
    await loginAsWaiter(page, 'Mesero Principal', 'M124578');
    await page.goto('/waiter');
    await page.getByTestId('waiter-table-mesa-1').click();
    await page.getByTestId('waiter-product-search').fill('2x1');
    await page.locator('button[data-testid^="waiter-product-"]:enabled').first().click();
    const persisted = page.waitForResponse(r =>
      r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders/waiter-sync');
    await page.getByTestId('waiter-save-order').click();
    const result = await persisted;
    expect(result.status()).toBe(201);
    const order = await result.json() as { id: string; number: string; status: string };
    expect(order.id).toBeTruthy();
    expect(order.number).toBeTruthy();
    expect(order.status).toBe('OPEN');
    await expect(page.getByRole('heading', { name: 'Mesero Principal', exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('waiter-table-mesa-1')).toContainText('Con servicio');
    await expect(page.getByTestId('waiter-table-mesa-1')).toContainText(/COP/);

    await resetSession(page);
    await login(page);
    await page.goto('/tables');
    await expect(page.getByTestId('table-card-mesa-1')).toContainText('Activa');
    await page.goto('/pos');
    await expect(page.getByTestId('order-card-' + order.number.toLowerCase())).toBeVisible();
  });

  test('sale can be created from POS', async ({ page }) => {
    await login(page);
    await ensureCashOpen(page);
    await page.goto('/pos');
    await page.getByTestId('pos-product-hamb-2x1').click();
    await page.getByTestId('pos-product-cc-org-400').click();
    await page.getByTestId('pos-delivery-mode').selectOption('COUNTER');
    const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders');
    await page.getByTestId('pos-delivery-save').click();
    const result = await created;
    expect(result.status()).toBe(201);
    const order = await result.json() as { id: string; number: string };
    await page.getByTestId('order-card-' + order.number.toLowerCase()).click();
    await checkoutCashOrder(page, order.id);
  });

  test('counter order can be opened and stay editable in POS', async ({ page }) => {
    await login(page);
    await ensureCashOpen(page);
    await page.goto('/pos');
    await page.getByTestId('pos-product-hamb-2x1').click();
    await page.getByTestId('pos-delivery-mode').selectOption({ label: 'Venta directa' });
    const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders');
    await page.getByTestId('pos-delivery-save').click();
    const response = await created;
    expect(response.status()).toBe(201);
    const order = await response.json() as { id: string; number: string; status: string };
    expect(order.status).toBe('OPEN');
    await page.getByTestId('order-card-' + order.number.toLowerCase()).click();
    await expect(page.getByTestId('pos-payment-panel')).toBeVisible();
    await expect(page.getByTestId('pos-cart-qty-hamb-2x1')).toHaveText('1');
    await expect(page.getByTestId('pos-delivery-save')).toHaveText('Guardar');
    await expect(page.getByTestId('pos-checkout-order')).toBeEnabled();
  });

  test('expense can be registered', async ({ page }) => {
    await login(page);
    const concept = `Mantenimiento QA ${Date.now()}`;
    await page.goto('/expenses');
    await page.getByTestId('expense-concept').fill(concept);
    await page.getByTestId('expense-classification').fill('Operación');
    await page.getByTestId('expense-amount').fill('3500');
    await page.getByTestId('expense-payment-method-select').selectOption({ label: 'Efectivo' });
    await page.getByTestId('expense-submit').click();
    await expect(page.getByText(concept)).toBeVisible();
  });

  test('daily report page is available and PDF opens', async ({ page }) => {
    await observeNativePdfBlobs(page);
    await login(page);
    // The dashboard also fetches this endpoint. Match the request's original
    // document, not the mutable frame URL, and consume its body immediately.
    const summaryPending = page.waitForResponse(r => {
      const request = r.request();
      const referer = request.headers()['referer'];
      return request.method() === 'GET' && new URL(r.url()).pathname === '/api/reports/operational' &&
        r.ok() && Boolean(referer) && new URL(referer).pathname.replace(/\/$/, '') === '/reports';
    }).then(async response => {
      expect(await response.finished()).toBeNull();
      return await response.json() as CashReportPdfSnapshot;
    });
    const [summary] = await Promise.all([summaryPending, page.goto('/reports')]);
    await expect(page.getByRole('heading', { name: 'Reportes', exact: true })).toBeVisible();
    expect(summary.journey.status).toBe('ABIERTA');
    expect(summary.sales.count).toBeGreaterThan(0);
    await clearObservedPdf(page);
    const popupPromise = page.waitForEvent('popup');
    const responsePromise = page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/reports/operational/pdf');
    await page.getByTestId('reports-open-pdf').click();
    const popup = await popupPromise;
    try {
      const response = await responsePromise;
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toContain('application/pdf');
      const bytes = await readActualOpenedPdf(page);
      assertCashReportPdf(bytes, summary, 'Abierta');
    } finally { await popup.close(); }
  });

  test('purchase can be created from the frontend', async ({ page }) => {
    await login(page);
    await page.goto('/purchases');
    const invoice = `QA-${Date.now()}`;
    await page.getByTestId('purchase-supplier').selectOption({ label: 'Distribuidora Central' });
    await page.getByTestId('purchase-invoice').fill(invoice);
    const line = page.getByTestId('purchase-line-card');
    await expect(line).toHaveCount(1);
    await line.getByRole('combobox', { name: 'Tipo', exact: true }).selectOption('ingredient');
    await line.getByRole('combobox', { name: /^Item Obligatorio$/ }).selectOption({ label: 'Carne de hamburguesa' });
    await expect(line.getByRole('combobox', { name: 'Presentación de compra', exact: true })).toHaveValue('');
    await line.getByTestId('purchase-line-quantity-input').fill('2');
    await line.getByTestId('purchase-line-unit-cost-input').fill('1500');
    await expect(page.getByText('Total proyectado', { exact: true }).locator('..')).toContainText('COP 3.000');
    const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/purchases');
    await page.getByTestId('purchase-submit').click();
    const response = await created;
    expect(response.status()).toBe(201);
    const purchase = await response.json() as { id: string; invoiceNumber: string };
    expect(purchase.id).toBeTruthy();
    expect(purchase.invoiceNumber).toBe(invoice);
    await expect(page.getByRole('heading', { name: 'Detalle de compra', exact: true })).toBeVisible();
    await expect(page.getByText('Total de la compra', { exact: true }).locator('..')).toContainText('COP 3.000');
    const entry = page.getByRole('button').filter({ hasText: invoice });
    await expect(entry).toHaveCount(1);
    await expect(entry).toContainText('Distribuidora Central');
    await expect(entry).toContainText('COP 3.000');
    await entry.click();
    await expect(page.getByText('Carne de hamburguesa', { exact: true }).filter({ visible: true }).last()).toBeVisible();
    await expect(page.getByText('2 x COP 1.500', { exact: true })).toBeVisible();
  });

  test('dine-in order can be opened from tables and checked out later', async ({ page }) => {
    await login(page);
    await ensureCashOpen(page);
    await clearActiveOrders(page);
    await page.goto('/tables');
    const table = page.getByTestId('table-card-mesa-1');
    const openTable = table.getByRole('link', { name: 'Abrir comanda de Mesa 1', exact: true });
    const tableId = new URL((await openTable.getAttribute('href'))!, page.url()).searchParams.get('tableId');
    expect(tableId).toBeTruthy();
    await openTable.click();
    await expect(page.getByRole('heading', { name: 'POS — 2X1 Burger Co', exact: true })).toBeVisible();
    await expect(page.getByTestId('pos-delivery-mode')).toHaveValue('DINE_IN');
    await expect(page.getByTestId('order-table-select')).toHaveValue(tableId!);
    const nextOrders = page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === '/api/orders' && url.searchParams.get('activeOnly') === 'true' && response.ok();
    });
    await page.getByTestId('pos-product-hamb-2x1').click();
    await expect(page.getByTestId('pos-cart-qty-hamb-2x1')).toHaveText('1');
    await nextOrders;
    await expect(page.getByTestId('pos-cart-qty-hamb-2x1')).toHaveText('1');
    await expect(page.getByTestId('order-table-select')).toHaveValue(tableId!);
    const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders');
    await page.getByTestId('pos-delivery-save').click();
    const response = await created;
    expect(response.status()).toBe(201);
    const order = await response.json() as { id: string; number: string; status: string };
    expect(order.status).toBe('OPEN');
    await page.getByTestId('order-card-' + order.number.toLowerCase()).click();
    await checkoutCashOrder(page, order.id);
    await page.goto('/tables');
    await expect(table).toContainText('Sin comanda activa');
  });

  test('cashier cannot access restricted admin modules', async ({ page }) => {
    await loginAs(page, 'cashier@2x1burgerco.local', 'Cashier12345*');
    await expect(page.getByTestId('nav-users')).toHaveCount(0);
    await page.goto('/users');
    await expect(page.getByText('No tienes permisos para este módulo')).toBeVisible();
  });

  test('POS prevents selling above direct stock', async ({ page }) => {
    await login(page);
    await ensureCashOpen(page);
    await page.goto('/pos');

    const productCard = page.getByTestId('pos-product-cc-org-400');
    const productText = (await productCard.textContent()) ?? '';
    const stockMatch = productText.match(/Stock\s*(\d+)/i);
    const availableStock = Number(stockMatch?.[1] ?? 0);

    expect(availableStock).toBeGreaterThan(0);

    for (let index = 0; index < availableStock + 1; index += 1) {
      await page.getByTestId('pos-product-cc-org-400').click();
    }
    await expect(page.getByTestId('pos-cart-qty-cc-org-400')).toHaveText(String(availableStock));
    await expect(page.getByText('Stock insuficiente para Coca-Cola Original 400 ml').first()).toBeVisible();
  });

  test('admin can assign a delivery order and a rider can operate it end to end', async ({ page, browser }) => {
    await login(page);
    await ensureCashOpen(page);
    await clearActiveOrders(page);
    const deliverySuffix = Date.now();
    const customerName = `Cliente QA Domicilio ${deliverySuffix}`;
    const customerPhone = `300${String(deliverySuffix).slice(-7)}`;

    await page.goto('/pos');
    await page.getByTestId('pos-product-hamb-2x1').click();
    await page.getByTestId('pos-delivery-mode').selectOption({ label: 'Domicilio' });
    await page.getByTestId('pos-delivery-customer-name').fill(customerName);
    await page.getByTestId('pos-delivery-phone').fill(customerPhone);
    // Known local-free zone in the laboratory catalog; no external maps provider.
    await page.getByTestId('pos-delivery-reference').fill('Condados de la Alborada');
    await page.getByTestId('pos-delivery-neighborhood').fill('Condados de la Alborada');
    await expect(page.getByTestId('pos-delivery-pricing-status')).toContainText('GRATIS');
    await expect(page.getByTestId('pos-delivery-final-fee')).toContainText('COP 0');
    await expect(page.getByTestId('pos-delivery-can-checkout')).toContainText('Habilitado');
    const creation = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders');
    await page.getByTestId('pos-delivery-save').click();
    const created = await creation;
    expect(created.status()).toBe(201);
    const order = await created.json() as { id: string; number: string; status: string; customerName: string };
    expect(order.id).toBeTruthy();
    expect(order.status).toBe('OPEN');
    expect(order.customerName).toBe(customerName);
    const orderCard = page.getByTestId('order-card-' + order.number.toLowerCase());
    await orderCard.click();
    await expect(page.getByRole('heading', { name: 'Editar pedido', exact: true })).toBeVisible();
    await expect(page.getByTestId('pos-delivery-customer-name')).toHaveValue(customerName);
    // Today's workflow requires kitchen confirmation before departure.
    const serve = page.getByRole('button', { name: 'SERVIDA', exact: true });
    await expect(serve).toBeEnabled();
    const kitchen = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders/' + order.id + '/kitchen-transition');
    await serve.click();
    const served = await kitchen;
    expect(served.status()).toBe(201);
    expect(await served.json()).toMatchObject({ id: order.id, status: 'SERVED' });
    await expect(serve).toHaveCount(0);

    await page.goto('/deliveries');
    await expect(page.getByTestId('deliveries-workspace')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Domicilios', exact: true })).toBeVisible();
    const deliveryCard = page.getByTestId('deliveries-queue-item').filter({ hasText: customerName });
    await expect(deliveryCard).toHaveCount(1);
    await deliveryCard.click();
    const detail = page.getByTestId('deliveries-detail');
    await expect(detail).toContainText(customerName);
    await detail.getByLabel('Asignar repartidor', { exact: true }).selectOption({ label: 'Domiciliario Principal' });
    const assignment = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders/' + order.id + '/assign-rider');
    await detail.getByTestId('deliveries-assign-button').click();
    const assigned = await assignment;
    expect(assigned.status()).toBe(201);
    const assignedOrder = await assigned.json();
    expect(assignedOrder.id).toBe(order.id);
    expect(assignedOrder.assignedRiderId).toBeTruthy();
    await expect(detail).toContainText('Responsable actual: Domiciliario Principal');

    // Independent real browser sessions: keep the administrator authenticated.
    const riderContext = await browser.newContext();
    const riderPage = await riderContext.newPage();
    try {
      await loginAsDelivery(riderPage, 'Domiciliario Principal', 'D124578', '/delivery', 'Domiciliario Principal');
      const riderCard = riderPage.getByRole('article', { name: 'Entrega ' + order.number, exact: true });
      await expect(riderCard).toContainText(customerName);
      const departed = riderPage.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders/' + order.id + '/delivery-workflow');
      await riderCard.getByRole('button', { name: 'Marcar en camino', exact: true }).click();
      const departedResponse = await departed;
      expect(departedResponse.status()).toBe(201);
      expect(await departedResponse.json()).toMatchObject({ id: order.id, deliveryWorkflowStatus: 'IN_TRANSIT' });
      await expect(riderCard).toContainText('En camino');
      await riderCard.getByRole('button', { name: 'Marcar entregado', exact: true }).click();
      const delivered = riderPage.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/orders/' + order.id + '/delivery-workflow');
      await riderCard.getByRole('group', { name: 'Confirmar entrega' }).getByRole('button', { name: 'Confirmar entrega', exact: true }).click();
      const deliveredResponse = await delivered;
      expect(deliveredResponse.status()).toBe(201);
      expect(await deliveredResponse.json()).toMatchObject({ id: order.id, deliveryWorkflowStatus: 'DELIVERED' });
      await expect(riderCard).toHaveCount(0);
      await expect(riderPage.getByText(customerName)).toHaveCount(0);
      await expect(page.getByTestId('deliveries-workspace')).toBeVisible();
      await expect(page).not.toHaveURL(/\/login/);
    } finally {
      await riderContext.close();
    }
  });

  test('expired session returns user to login', async ({ page }) => {
    await login(page);
    await page.context().clearCookies();
    await page.evaluate(() => {
      window.localStorage.setItem('inventory_fastfood_access_token', 'invalid-token');
    });
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('cash can be closed from the frontend', async ({ page }) => {
    await login(page);
    await ensureCashOpen(page);
    await clearActiveOrders(page);
    await page.goto('/cash');
    await page.getByTestId('cash-use-expected').click();
    await page
      .getByLabel('Confirmo que revisé el arqueo, los bloqueos y el resumen antes de cerrar esta caja.')
      .check();
    await page
      .getByLabel(
        'Confirmo que resolví o revisé explícitamente comandas abiertas, pagos descuadrados y gastos sin clasificar antes del cierre.',
      )
      .check();
    await page.getByLabel('Confirmación final').fill('CERRAR');
    await expect(page.getByTestId('cash-close-submit')).toBeEnabled();
    const closing = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/cash-register/close');
    await page.getByTestId('cash-close-submit').click();
    const closed = await closing;
    expect(closed.status()).toBe(201);
    const result = await closed.json();
    expect(result.status).toBe('CLOSED');
    expect(result.id).toBeTruthy();
    expect(result.dailyClosure?.id).toBeTruthy();
    expect(Date.parse(result.closedAt)).toBeGreaterThanOrEqual(Date.parse(result.openedAt));
    closedCash = result;
    await expect(page.getByRole('heading', { name: 'Abrir caja' })).toBeVisible({
      timeout: 10000,
    });
  });

  test('dashboard shows pending opening after closing cash', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard');
    // Current dashboard contract: a closed register surfaces the reopen banner,
    // the "Caja al cierre" metric and the "Abrir caja" state hint.
    await expect(page.getByText('Abrí la caja para empezar a operar')).toBeVisible();
    await expect(page.getByText('Caja al cierre').filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByText('Abrir caja', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  });

  test('daily closure appears in historical reports after closing cash', async ({ page }) => {
    await observeNativePdfBlobs(page);
    await login(page);
    expect(closedCash?.dailyClosure.id).toBeTruthy();
    const commercialDate = new Date(closedCash.openedAt).toLocaleDateString('sv-SE', { timeZone: 'America/Bogota' });
    const history = page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === '/api/reports/daily-closures' &&
        url.searchParams.get('from') === commercialDate && url.searchParams.get('to') === commercialDate && response.ok();
    });
    await page.goto('/reports');
    await expect(page.getByRole('heading', { name: 'Histórico de cierres' })).toBeVisible();
    // If the serial suite itself straddles local midnight, query the actual
    // opening day rather than the wall clock at the moment of the assertion.
    const from = page.getByTestId('reports-date-from');
    const to = page.getByTestId('reports-date-to');
    if (await from.inputValue() !== commercialDate || await to.inputValue() !== commercialDate) {
      await from.fill(commercialDate);
      await to.fill(commercialDate);
    }
    const response = await history;
    const records = await response.json();
    const stored = records.find((row: { id: string }) => row.id === closedCash.dailyClosure.id);
    expect(stored).toMatchObject({ id: closedCash.dailyClosure.id, businessDate: commercialDate,
      journey: { currentSessionId: closedCash.id, status: 'CERRADA', openedAt: closedCash.openedAt, closedAt: closedCash.closedAt } });
    const card = page.getByTestId(`report-closure-${closedCash.dailyClosure.id}`);
    await expect(card).toBeVisible();
    await expect(card.getByText(commercialDate, { exact: true })).toBeVisible();
    await clearObservedPdf(page);
    const popupPending = page.waitForEvent('popup');
    const pdf = page.waitForResponse(r => r.request().method() === 'GET' &&
      new URL(r.url()).pathname === `/api/reports/daily-closures/${closedCash.dailyClosure.id}/pdf`);
    await card.getByRole('button', { name: 'Reimprimir', exact: true }).click();
    const popup = await popupPending;
    try {
      const document = await pdf;
      expect(document.status()).toBe(200);
      expect(document.headers()['content-type']).toContain('application/pdf');
      const bytes = await readActualOpenedPdf(page);
      expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
      assertCashReportPdf(bytes, stored, 'Cerrada');
    } finally { await popup.close(); }
  });
});
