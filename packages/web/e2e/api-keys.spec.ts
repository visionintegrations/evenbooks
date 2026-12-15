import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/**
 * P10a API keys (design/p10a-api-keys-compat.md) against a live engine: an administrator creates a key from
 * Gear → API keys, sees the full key once, the engine accepts it, revokes it in the UI, and the engine refuses it.
 * Invented names only.
 */
test('API keys: create, see once, use, revoke', async ({ page, request, context }) => {
  await newCompany(request, page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);

  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'API keys' }).click();
  await expect(page).toHaveURL(/\/settings\/api-keys$/);
  await expect(page.getByRole('heading', { name: 'API keys', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'How keys work' })).toContainText('acts as the person');
  await expect(page.getByText('No API keys yet.')).toBeVisible();

  await page.getByRole('button', { name: 'Create API key' }).click();
  const create = page.getByRole('dialog', { name: 'Create API key' });
  await create.getByLabel('Name').fill('Event calendar sync');
  await create.getByRole('button', { name: 'Create' }).click();

  const shown = page.getByRole('dialog', { name: 'Copy your API key' });
  const secretField = shown.getByLabel('API key');
  await expect(secretField).not.toHaveValue('');
  const secret = await secretField.inputValue();
  expect(secret.length).toBeGreaterThan(20);
  await shown.getByRole('button', { name: 'Copy' }).click();
  await expect(shown.getByRole('button', { name: /^(Copy|Copied)$/ })).toBeVisible();
  await shown.getByRole('button', { name: 'Done' }).click();
  await expect(shown).toBeHidden();

  // The list shows the name and masked prefix only; the full key is gone for good.
  const table = page.getByRole('table', { name: 'API keys' });
  await expect(table).toContainText('Event calendar sync');
  await expect(page.getByText(secret)).toHaveCount(0);
  await page.reload();
  await expect(table).toContainText('Event calendar sync');
  expect(await page.content()).not.toContain(secret);

  // The engine accepts the key (it carries its company) ...
  const withKey = { authorization: `Bearer ${secret}` };
  expect((await request.get('/api/customers', { headers: withKey })).status()).toBe(200);

  // ... until it is revoked here.
  await page.getByRole('button', { name: 'Revoke Event calendar sync' }).click();
  const confirm = page.getByRole('dialog', { name: 'Revoke API key Event calendar sync?' });
  await confirm.getByRole('button', { name: 'Revoke key' }).click();
  await expect(page.getByText('API key revoked.')).toBeVisible();
  await expect(page.getByText('No API keys yet.')).toBeVisible();
  expect([401, 403]).toContain((await request.get('/api/customers', { headers: withKey })).status());
});
