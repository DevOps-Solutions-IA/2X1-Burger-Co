import { expect, test } from '@playwright/test';

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required in the isolated E2E runner`);
  return value;
};

test('logout cancels an in-flight reporting GET and revokes old bearer without touching mutations', async ({ page }) => {
  let releaseReport!: () => void;
  const holdFirstReport = new Promise<void>((resolve) => { releaseReport = resolve; });
  let capturedFirstReport = false;
  const unauthorizedReports: string[] = [];
  page.on('response', (response) => {
    if (response.status() === 401 &&
      new URL(response.url()).pathname === '/api/reports/operational') {
      unauthorizedReports.push(response.request().method());
    }
  });

  await page.route('**/api/reports/operational', async (route) => {
    if (!capturedFirstReport) {
      capturedFirstReport = true;
      await holdFirstReport;
    }
    // Cancellation is the expected outcome. Do not force a canceled browser
    // request to reach the server after logout.
    await route.continue().catch(() => undefined);
  });

  try {
    await page.goto('/login');
    await page.getByTestId('login-email').fill(requiredEnv('EPHEMERAL_ADMIN_EMAIL'));
    await page.getByTestId('login-password').fill(requiredEnv('EPHEMERAL_ADMIN_PASSWORD'));
    const loginPromise = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/auth/login' && response.request().method() === 'POST');
    await page.getByTestId('login-submit').click();
    const loginResponse = await loginPromise;
    expect(loginResponse.status()).toBe(201);
    const loginPayload = await loginResponse.json() as { accessToken: string };
    expect(loginPayload.accessToken).toBeTruthy();
    await expect(page).toHaveURL((url) => url.pathname === '/dashboard', { timeout: 20_000 });
    await expect.poll(() => capturedFirstReport, { timeout: 15_000 }).toBe(true);

    const logoutPromise = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/auth/logout' && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Cerrar sesión' }).click();
    expect((await logoutPromise).status()).toBe(201);
    // The old GET is still intercepted when the server has revoked the JWT.
    // Releasing it now would return 401 unless client cancellation happened.
    releaseReport();
    await expect(page).toHaveURL((url) => url.pathname === '/login', { timeout: 15_000 });
    await page.goto('/dashboard');
    await expect(page).toHaveURL((url) => url.pathname === '/login', { timeout: 15_000 });
    const accessRejected = await page.request.get(new URL('/api/auth/me', page.url()).toString(), {
      headers: { Authorization: `Bearer ${loginPayload.accessToken}` },
    });
    expect(accessRejected.status(), 'Logout must revoke old access JWT on the server').toBe(401);
    expect(unauthorizedReports, 'A stale topbar read must be canceled before logout revocation').toEqual([]);
  } finally {
    releaseReport();
  }
});
