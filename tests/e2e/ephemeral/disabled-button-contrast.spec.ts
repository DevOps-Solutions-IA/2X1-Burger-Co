import { expect, test } from '@playwright/test';
import { expectAccessiblePage } from './accessibility';

function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for ephemeral UI tests.`);
  return value;
}

const email = requiredEnv('EPHEMERAL_ADMIN_EMAIL');
const password = requiredEnv('EPHEMERAL_ADMIN_PASSWORD');

function luminance([r, g, b]: [number, number, number]) {
  const linearize = (value: number) => {
    const normalized = value / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return linearize(r) * 0.2126 + linearize(g) * 0.7152 + linearize(b) * 0.0722;
}

function rgb(value: string) {
  const channels = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
  if (!channels || (channels[4] !== undefined && Number(channels[4]) < 1)) {
    throw new Error(`Expected fully opaque CSS RGB color; received: ${value}`);
  }
  return channels.slice(1, 4).map(Number) as [number, number, number];
}

test('disabled CRM inbox refresh stays legible and its re-enabled state passes WCAG AA', async ({ page }) => {
  await page.goto('/login');
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL((url) => url.pathname === '/dashboard');
  await page.goto('/sofia/conversations', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('sofia-conversations-page')).toBeVisible();
  await expect(page.getByTestId('sofia-conversations-boundary-loading')).toHaveCount(0);
  const refresh = page.getByTestId('sofia-conversations-refresh');
  await expect(refresh).toBeEnabled();

  await refresh.evaluate((element) => element.setAttribute('disabled', ''));
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveCSS('opacity', '1');
  await expect(refresh).toHaveCSS('pointer-events', 'none');
  const colors = await refresh.evaluate((element) => {
    const style = getComputedStyle(element);
    return { text: style.color, background: style.backgroundColor, opacity: style.opacity };
  });
  expect(colors.opacity).toBe('1');
  const foreground = luminance(rgb(colors.text));
  const background = luminance(rgb(colors.background));
  const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  expect(ratio, 'Disabled inbox refresh must retain WCAG AA 4.5:1 text contrast').toBeGreaterThanOrEqual(4.5);

  await refresh.evaluate((element) => element.removeAttribute('disabled'));
  await expect(refresh).toBeEnabled();
  await expect(refresh).toHaveCSS('opacity', '1');
  await expectAccessiblePage(page);
});
