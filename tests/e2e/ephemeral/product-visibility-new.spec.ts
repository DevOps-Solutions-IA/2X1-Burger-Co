import { expect, test } from '@playwright/test';

const required = (key: string) => {
  const value = process.env[key];
  if (!value) throw new Error(`Required isolated setting: ${key}`);
  return value;
};
const api = required('EPHEMERAL_API_BASE_URL');
const run = required('EPHEMERAL_TEST_RUN_ID').replace(/[^a-z0-9]/gi, '').slice(-12);

test('new prepared product appears in Products despite non-commercial SKU', async ({ page, request }) => {
  await page.goto('/login');
  await page.getByTestId('login-email').fill(required('EPHEMERAL_ADMIN_EMAIL'));
  await page.getByTestId('login-password').fill(required('EPHEMERAL_ADMIN_PASSWORD'));
  const authResponse = page.waitForResponse(response => response.url().endsWith('/auth/login') && response.request().method() === 'POST');
  await page.getByTestId('login-submit').click();
  const auth = { Authorization: `Bearer ${(await (await authResponse).json()).accessToken}` };
  await expect(page).toHaveURL((url) => url.pathname === '/dashboard');
  const list = await request.get(`${api}/products`, { headers: auth });
  expect(list.ok()).toBe(true);
  const products: Array<{ id: string; kind: string; categoryId: string; unitId: string }> = await list.json();
  const template = products.find(product => product.kind === 'PREPARED' && product.categoryId && product.unitId);
  expect(template).toBeDefined();
  if (!template) return;
  const name = `Limonada de coco E2E ${run}`;
  const code = `LIMONADA-E2E-${run}`;
  const created = await request.post(`${api}/products`, { headers: auth, data: {
    code, name, kind: 'PREPARED', brand: 'HOUSE',
    categoryId: template.categoryId, unitId: template.unitId,
    salePrice: 8000, costPrice: 0, currentStock: 0, trackStock: false, isActive: true,
  } });
  expect(created.status()).toBe(201);
  await page.goto('/products');
  await page.getByPlaceholder('Nombre, código o categoría').fill(name);
  await expect(page.getByTestId('product-card').filter({ hasText: code })).toBeVisible();
  await page.reload();
  await page.getByPlaceholder('Nombre, código o categoría').fill(name);
  await expect(page.getByTestId('product-card').filter({ hasText: name })).toBeVisible();
});
