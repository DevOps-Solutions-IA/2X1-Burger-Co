import { expect, test } from '@playwright/test';

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required in the ephemeral runner.`);
  return value;
}

test('admin saves shared table groups independently and removes a direct override in the real UI', async ({ page }) => {
  await page.goto('/login');
  await page.getByTestId('login-email').fill(required('EPHEMERAL_ADMIN_EMAIL'));
  await page.getByTestId('login-password').fill(required('EPHEMERAL_ADMIN_PASSWORD'));
  await page.getByTestId('login-submit').click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20_000 });
  await page.goto('/tables');
  await expect(page.getByTestId('admin-table-groups')).toBeVisible();
  const prefix = 'QA Grupos Compartidos';
  const editor = page.getByTestId('admin-edit-table-group');
  const toolbar = page.getByTestId('group-admin-toolbar');
  const newGroup = toolbar.getByRole('button', { name: 'Nuevo grupo' });
  await expect(newGroup).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByPlaceholder('Salón, Exterior, Auxiliar')).toBeHidden();
  const group = (n: number) => page.getByTestId(`table-group-qa-grupos-compartidos-${n}`);
  const options = page.getByTestId('group-table-options');
  const save = async () => {
    const response = page.waitForResponse(res => /\/table-groups\/[^/]+$/.test(new URL(res.url()).pathname) && res.request().method() === 'PATCH');
    await toolbar.getByRole('button', { name: 'Guardar cambios del grupo' }).click();
    expect((await response).status()).toBe(200);
    await expect(toolbar.getByRole('button', { name: 'Guardar cambios del grupo' })).toBeEnabled();
  };
  for (const n of [1, 3]) {
    await newGroup.click();
    await expect(newGroup).toHaveAttribute('aria-expanded', 'true');
    await page.getByPlaceholder('Salón, Exterior, Auxiliar').fill(`${prefix} ${n}`);
    const response = page.waitForResponse(res => new URL(res.url()).pathname.endsWith('/table-groups') && res.request().method() === 'POST');
    await page.getByRole('button', { name: 'Crear grupo de mesas' }).click();
    expect((await response).status()).toBe(201);
    await expect(group(n)).toBeVisible();
    await expect(newGroup).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByPlaceholder('Salón, Exterior, Auxiliar')).toBeHidden();
    await group(n).click();
    await expect(editor.getByRole('textbox', { name: /Nombre del grupo/ })).toHaveValue(`${prefix} ${n}`);
    await options.getByRole('checkbox', { name: 'Mesa 1', exact: true }).check();
    if (n === 3) await editor.getByRole('button', { name: 'Seleccionar todas', exact: true }).click();
    await save();
    await expect(group(n)).toContainText('Mesa 1');
  }
  await toolbar.getByRole('combobox', { name: 'Grupo seleccionado' }).selectOption({ label: `${prefix} 1` });
  await expect(options.getByRole('checkbox', { name: 'Mesa 1', exact: true })).toBeChecked();
  await options.getByRole('checkbox', { name: 'Mesa 1', exact: true }).uncheck();
  await save();
  await expect(group(1)).toContainText('Aún no tiene mesas.');
  await expect(group(3)).toContainText('Mesa 1');
  await page.reload();
  await expect(group(3)).toContainText('Mesa 1');
  await group(3).click();
  await expect(options.getByRole('checkbox', { name: 'Mesa 1', exact: true })).toBeChecked();
  const direct = page.getByTestId('admin-direct-table-assignment').getByRole('combobox', { name: 'Asignar mesero a Mesa 1', exact: true });
  const waiter = await direct.locator('option').nth(1).getAttribute('value');
  expect(waiter).toBeTruthy();
  await direct.selectOption(waiter!);
  await expect(direct).toHaveValue(waiter!);
  await expect(direct).toBeEnabled();
  await direct.selectOption('');
  await expect(direct).toHaveValue('');
  await expect(direct).toBeEnabled();
  await page.reload();
  await expect(direct).toHaveValue('');
  await expect(group(3)).toContainText('Mesa 1');
  // Isolated QA groups are removed to leave no restrictive assignment state for other suites.
  for (const n of [1, 3]) {
    await group(n).click();
    page.once('dialog', dialog => dialog.accept());
    await toolbar.getByTestId('table-group-delete-button').click();
    await expect(group(n)).toHaveCount(0);
  }
});
