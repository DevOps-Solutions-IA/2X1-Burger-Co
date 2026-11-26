import { expect, test } from '@playwright/test';

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required in the isolated E2E runner`);
  return value;
};

test('login waits for initial refresh resolution; navigation retains authenticated session', async ({ page }) => {
  const releaseRefresh: { current?: () => void } = {};
  let firstRefreshSeen = false;
  const firstPending = new Promise<void>((resolve) => { releaseRefresh.current = resolve; });

  await page.route('**/api/auth/refresh', async route => {
    if (!firstRefreshSeen) {
      firstRefreshSeen = true;
      await firstPending;
    }
    await route.continue();
  });

  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  const submit = page.getByTestId('login-submit');
  await expect.poll(() => firstRefreshSeen, { timeout: 15_000 }).toBe(true);
  await page.getByTestId('login-email').fill(requiredEnv('EPHEMERAL_ADMIN_EMAIL'));
  await page.getByTestId('login-password').fill(requiredEnv('EPHEMERAL_ADMIN_PASSWORD'));
  await expect(submit, 'Cannot submit login while session restoration is pending').toBeDisabled();
  releaseRefresh.current?.();

  await expect(submit, 'Successful/failed restoration must unlock login').toBeEnabled({ timeout: 20_000 });
  const login = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/login' && r.request().method() === 'POST');
  await submit.click();
  expect((await login).status()).toBe(201);
  await expect(page).toHaveURL(url => url.pathname === '/dashboard', { timeout: 20_000 });

  await page.goto('/settings', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('checkbox', { name: 'Habilitar impresión térmica', exact: true }))
    .toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(url => url.pathname === '/settings');

  await page.goto('/sofia/customers', { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(url => url.pathname === '/sofia/crm/customers', { timeout: 20_000 });
  await expect(page.getByTestId('sofia-crm-customers-page')).toBeVisible();
  expect(new URL(page.url()).pathname).not.toBe('/login');
});
