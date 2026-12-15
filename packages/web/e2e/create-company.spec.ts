import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/**
 * Add a company (design/m8-create-company.md) against a live engine: from the top-bar switcher, add a company,
 * wait for its build, land in it, and use the optional invite step. The invite part ports the classic
 * `e2e/workspace-invites.spec.ts` case (invite step after Create workspace, design/m8-classic-e2e-port.md): an invalid
 * email is refused before any request, Staff is preselected, a failed send keeps the email and role and the retry
 * sends exactly once, in the new company. Invented names and example.test addresses only.
 */
test.setTimeout(600_000);
const BUILD_TIMEOUT = 300_000;

test('switcher → Add a company → build → switched in → invite step → Home', async ({ page, request }) => {
  await newCompany(request, page, { once: true });
  const t = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const name = `Larch Meadow Works ${t}`;
  const email = `create-company.invite.${t}@example.test`;

  await page.goto('/dashboard');
  await expect(page.getByTestId('company-name')).toHaveText('Evenbooks Web Test Co', { timeout: 30_000 });
  await page.getByRole('button', { name: /Switch company/ }).click();
  await page.getByRole('menuitem', { name: 'Add a company…' }).click();
  await expect(page).toHaveURL(/\/companies\/new$/);
  await expect(page.getByRole('heading', { name: 'Add a company' })).toBeVisible();

  await page.getByLabel('Business name').fill(name);
  await page.getByLabel('Country').selectOption('US');
  await expect(page.getByLabel('Home currency')).toHaveValue('USD');
  await page.getByRole('button', { name: 'Create company' }).click();

  const inviteHeading = page.getByRole('heading', { name: `Invite people to ${name}` });
  await expect(inviteHeading).toBeVisible({ timeout: BUILD_TIMEOUT });
  const newOrg = await page.evaluate(
    () =>
      (JSON.parse(localStorage.getItem('evenbooks.session') ?? '{}') as { organizationId?: string })
        .organizationId,
  );
  expect(newOrg).toBeTruthy();

  // Ported classic case: the invite step.
  const sent: { body: string; org: string | undefined }[] = [];
  let fail = true;
  await page.route('**/api/invite', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    sent.push({ body: route.request().postData() ?? '', org: route.request().headers()['organization-id'] });
    if (fail) {
      fail = false;
      return route.fulfill({ status: 500, json: { message: 'Internal server error' } });
    }
    return route.continue();
  });
  const role = page.getByLabel('Role');
  await expect(role.locator('option:checked')).toHaveText('Staff');
  await page.getByLabel('Email').fill('someone@example');
  await page.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByText('Enter an email address.')).toBeVisible();
  expect(sent).toHaveLength(0);

  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  expect(sent).toHaveLength(1);
  await expect(page.getByLabel('Email')).toHaveValue(email);
  await expect(role.locator('option:checked')).toHaveText('Staff');

  await page.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByRole('list', { name: 'Invitations sent' })).toContainText(email);
  expect(sent).toHaveLength(2);
  expect(JSON.parse(sent[1]!.body)).toMatchObject({ email });
  expect(sent.every((s) => s.org === newOrg)).toBe(true);

  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('company-name')).toHaveText(name, { timeout: 30_000 });

  // The previous company is still in the list.
  await page.getByRole('button', { name: /Switch company/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Evenbooks Web Test Co' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name })).toBeVisible();
});
