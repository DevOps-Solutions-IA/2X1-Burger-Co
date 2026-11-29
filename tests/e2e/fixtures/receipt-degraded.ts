import { expect, type Page } from '@playwright/test';

// These cases deliberately simulate unavailable transport. The test runner
// has no external network and real WhatsApp sending is disabled.
export async function assertRetiredCashReceipt(page: Page) {
  await expect(page.getByTestId('cash-page')).toBeVisible();
  const detail = page.getByRole('button', { name: 'Ver detalle de la venta', exact: true });
  await expect(detail).toHaveCount(1);
  await detail.click();
  await expect(page.getByTestId('cash-whatsapp-retired')).toBeVisible();
  await expect(page.getByTestId('cash-whatsapp-retired')).toContainText('Envío directo por WhatsApp no disponible');
  await expect(page.getByRole('button', { name: 'Abrir comprobante', exact: true }).filter({ visible: true }).last()).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Enviar o reenviar por WhatsApp', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('cash-global-error')).toHaveCount(0);
}

export async function assertPosReceiptDegraded(page: Page, accessToken: string, status: 409 | 503) {
  await page.unroute('**/api/sales**');
  await page.unroute('**/api/whatsapp/session');
  const headers = { Authorization: 'Bearer ' + accessToken };
  const current = await page.request.get('/api/cash-register/current', { headers });
  expect(current.ok()).toBe(true);
  if (!(await current.json())) {
    const opened = await page.request.post('/api/cash-register/open', { headers, data: { openingAmount: 90000 } });
    expect(opened.status()).toBe(201);
  }
  const products = await page.request.get('/api/products/sellable', { headers });
  expect(products.ok()).toBe(true);
  const product = ((await products.json()) as { id: string; kind: string; currentStock: number }[])
    .find(item => item.kind === 'DIRECT_STOCK' && Number(item.currentStock) > 5);
  expect(product).toBeTruthy();
  // Canonical recipient is persisted in the synthetic order; never send.
  const created = await page.request.post('/api/orders', {
    headers, data: { type: 'COUNTER', customerName: 'QA comprobante aislado', customerPhone: '3000002301',
      items: [{ productId: product!.id, quantity: 1 }] },
  });
  expect(created.status()).toBe(201);
  const order = await created.json() as { id: string; number: string };
  let sendAttempts = 0;
  await page.route('**/api/whatsapp/sales/**/send-receipt', async route => {
    sendAttempts += 1;
    await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
  });
  await page.route('**/api/whatsapp/session', async route => {
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ message: 'QA transport unavailable' }) });
  });
  await page.goto('/pos', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('pos-page')).toBeVisible();
  await page.getByTestId('order-card-' + order.number.toLowerCase()).click();
  await expect(page.getByTestId('pos-checkout-order')).toBeEnabled();
  const checkout = page.waitForResponse(response => response.request().method() === 'POST' &&
    new URL(response.url()).pathname === '/api/orders/' + order.id + '/checkout');
  await page.getByTestId('pos-checkout-order').click();
  await page.getByRole('button', { name: 'Sí, cobrar y cerrar', exact: true }).click();
  const result = await checkout;
  expect(result.status()).toBe(201);
  const sale = (await result.json()).sale;
  expect(sale.id).toBeTruthy();
  expect(sale.customerPhone.replace(/\D/g, '')).toMatch(/3000002301$/);
  await expect(page.getByRole('button', { name: 'Imprimir', exact: true })).toBeVisible();
  const session = page.waitForResponse(response => new URL(response.url()).pathname === '/api/whatsapp/session');
  await page.getByTestId('pos-whatsapp-receipt-open').click();
  expect((await session).status()).toBe(status);
  const dialog = page.getByRole('dialog', { name: 'Solicitar comprobante por WhatsApp' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Conexión del canal no verificada', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Solicitar aprobación', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('status').filter({ hasText: 'No enviado.' })).toBeVisible();
  expect(sendAttempts).toBe(0);
  await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(page.getByTestId('pos-page')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Imprimir', exact: true })).toBeVisible();
  await page.goto('/cash', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('cash-page')).toBeVisible();
  await expect(page.getByTestId('cash-global-error')).toHaveCount(0);
  expect(sendAttempts).toBe(0);
}
