import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { expectAccessiblePage } from './accessibility';

function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for isolated recipe E2E.`);
  return value;
}

const email = requiredEnv('EPHEMERAL_ADMIN_EMAIL');
const password = requiredEnv('EPHEMERAL_ADMIN_PASSWORD');
const apiBaseUrl = requiredEnv('EPHEMERAL_API_BASE_URL');

type Product = {
  id: string;
  kind: 'PREPARED' | 'DIRECT_STOCK';
  categoryId: string;
  unitId: string;
};
type Ingredient = { id: string; name: string };

async function loginAndCaptureToken(page: Page) {
  await page.goto('/login');
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  const loginResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith('/auth/login') && response.request().method() === 'POST',
  );
  await page.getByTestId('login-submit').click();
  const loginResponse = await loginResponsePromise;
  expect(loginResponse.ok()).toBe(true);
  const payload: { accessToken: string } = await loginResponse.json();
  expect(typeof payload.accessToken).toBe('string');
  await expect(page).toHaveURL((url) => url.pathname === '/dashboard');
  return { Authorization: `Bearer ${payload.accessToken}` };
}

async function createPreparedProduct(
  request: APIRequestContext, auth: { Authorization: string }, suffix: string,
) {
  const response = await request.get(`${apiBaseUrl}/products`, { headers: auth });
  expect(response.ok()).toBe(true);
  const products: Product[] = await response.json();
  const template = products.find((product) =>
    product.kind === 'PREPARED' && product.categoryId && product.unitId);
  expect(template, 'The isolated catalog must have a prepared product template').toBeDefined();
  if (!template) throw new Error('Prepared template unavailable');

  const uniqueCode = `E2E-NEW-RECIPE-${requiredEnv('EPHEMERAL_TEST_RUN_ID').replace(/[^a-z0-9]/gi, '').slice(-15)}-${suffix}`;
  const name = `E2E Recipe First Time ${suffix}`;
  const created = await request.post(`${apiBaseUrl}/products`, {
    headers: auth,
    data: {
      code: uniqueCode,
      name,
      categoryId: template.categoryId,
      unitId: template.unitId,
      kind: 'PREPARED',
      brand: 'HOUSE',
      salePrice: 15000,
      costPrice: 0,
      isActive: true,
      trackStock: false,
      currentStock: 0,
      requiresBundle: false,
    },
  });
  expect(created.status(), 'Create one synthetic prepared product in the disposable database').toBe(201);
  const product: { id: string } = await created.json();
  expect(product.id).toBeTruthy();
  return { ...product, name };
}

test('new recipe UI creates a missing composition, then blocks overwrite of existing recipe', async ({ page, request }) => {
  const auth = await loginAndCaptureToken(page);
  const product = await createPreparedProduct(request, auth, 'UI');
  const allIngredients = await request.get(`${apiBaseUrl}/ingredients`, { headers: auth });
  expect(allIngredients.ok()).toBe(true);
  const ingredients: Ingredient[] = await allIngredients.json();
  expect(ingredients.length).toBeGreaterThan(0);
  const ingredient = ingredients[0]!;

  await page.goto('/recipes');
  await page.getByRole('button', { name: 'Nueva receta' }).click();
  await expect(page.getByTestId('recipe-create-guidance')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Crear producto preparado' }))
    .toHaveAttribute('href', '/products');

  await page.getByLabel('Producto preparado').selectOption({ label: product.name });
  await expect(page.getByRole('button', { name: 'Crear receta', exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Insumo Obligatorio' }).selectOption(ingredient.id);
  await page.getByRole('spinbutton', { name: 'Cantidad Obligatorio' }).fill('1.5');
  const postRequest = page.waitForResponse((response) =>
    response.url().includes(`/recipes/${product.id}`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Crear receta', exact: true }).click();
  const posted = await postRequest;
  expect(posted.status()).toBe(201);
  // Verify the actual computed success-toast foreground, not only the source
  // token. This toast and the recipe eyebrow are also audited by axe below.
  await expect(page.locator('[data-sonner-toast][data-type="success"]'))
    .toHaveCSS('color', 'rgb(20, 83, 45)');
  await expect(page.getByRole('button', { name: 'Guardar receta', exact: true })).toBeVisible();
  const saved = await request.get(`${apiBaseUrl}/recipes/${product.id}`, { headers: auth });
  expect(saved.ok()).toBe(true);
  const composition: { id: string; items: Array<{ ingredientId: string; quantity: string }> } = await saved.json();
  expect(composition.items).toHaveLength(1);
  expect(composition.items[0]!.ingredientId).toBe(ingredient.id);
  expect(Number(composition.items[0]!.quantity)).toBe(1.5);

  // Start a second "new" attempt; the existing recipe must be visible but never writable.
  await page.getByRole('button', { name: 'Nueva receta' }).click();
  await page.getByLabel('Producto preparado').selectOption({ label: product.name });
  await expect(page.getByTestId('recipe-already-exists')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Crear receta', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Editar receta existente' })).toBeVisible();
  await expect(page.getByText('01 / Producto base'))
    .toHaveCSS('color', 'rgb(138, 79, 12)');
  await expectAccessiblePage(page);
  await page.getByRole('button', { name: 'Editar receta existente' }).click();
  await expect(page.getByRole('button', { name: 'Guardar receta', exact: true })).toBeVisible();
});

test('concurrent first-time recipe POST requests permit exactly one winner without replacing ingredients', async ({ page, request }) => {
  const auth = await loginAndCaptureToken(page);
  const product = await createPreparedProduct(request, auth, 'RACE');
  const response = await request.get(`${apiBaseUrl}/ingredients`, { headers: auth });
  expect(response.ok()).toBe(true);
  const ingredients: Ingredient[] = await response.json();
  const ingredient = ingredients[0];
  expect(ingredient).toBeDefined();
  if (!ingredient) throw new Error('Synthetic ingredient unavailable');
  const [first, second] = await Promise.all([
    request.post(`${apiBaseUrl}/recipes/${product.id}`, {
      headers: auth,
      data: { name: 'Concurrency first', yieldQuantity: 1,
        items: [{ ingredientId: ingredient.id, quantity: 1, wastePercent: 0 }] },
    }),
    request.post(`${apiBaseUrl}/recipes/${product.id}`, {
      headers: auth,
      data: { name: 'Concurrency second', yieldQuantity: 1,
        items: [{ ingredientId: ingredient.id, quantity: 2, wastePercent: 0 }] },
    }),
  ]);
  expect([first.status(), second.status()].sort((a, b) => a - b)).toEqual([201, 409]);
  const winner = first.ok() ? 'Concurrency first' : 'Concurrency second';
  const originalQuantity = first.ok() ? 1 : 2;
  const saved = await request.get(`${apiBaseUrl}/recipes/${product.id}`, { headers: auth });
  expect(saved.ok()).toBe(true);
  const data: { name: string; items: Array<{ quantity: string }> } = await saved.json();
  expect(data.name).toBe(winner);
  expect(data.items).toHaveLength(1);
  expect(Number(data.items[0]!.quantity)).toBe(originalQuantity);
});
