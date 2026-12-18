import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/**
 * Behaviour ported from the classic `e2e/workspace-invites.spec.ts` (design/m8-classic-e2e-port.md), on the web
 * app's Manage users invite: an invalid email is refused before anything is sent, a role is preselected (Staff),
 * and a failed request keeps the email and role so a retry sends the invitation exactly once.
 * Invented names and example.test addresses only.
 */
test('invite: invalid email refused, Staff preselected, a failed send keeps the entry and the retry sends once', async ({
  page,
  request,
}) => {
  await newCompany(request, page);
  const email = `classic-port.invite.${Date.now().toString(36)}@example.test`;

  const sent: string[] = [];
  let fail = true;
  await page.route('**/api/invite', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    sent.push(route.request().postData() ?? '');
    if (fail) {
      fail = false;
      return route.fulfill({ status: 503, json: { message: 'Unavailable' } });
    }
    return route.continue();
  });

  await page.goto('/settings/users');
  await expect(page.getByRole('heading', { name: 'Manage users' })).toBeVisible();
  await page.getByRole('button', { name: 'Add user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite a user' });
  const role = dialog.getByLabel('Role');
  await expect(role.locator('option:checked')).toHaveText('Staff');

  // An address without a domain dot passes the browser's own check but not ours: a field error and no request.
  await dialog.getByLabel('Email').fill('someone@example');
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(dialog.getByText('Enter an email address.')).toBeVisible();
  expect(sent).toHaveLength(0);

  // Pick Admin, then the first send fails: the dialog stays open with both values kept.
  await dialog.getByLabel('Email').fill(email);
  await role.selectOption({ label: 'Admin' });
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect(sent).toHaveLength(1);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Email')).toHaveValue(email);
  await expect(role.locator('option:checked')).toHaveText('Admin');

  // The retry goes through once and the person is listed as invited with that role.
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText(`Invitation sent to ${email}`)).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(JSON.parse(sent[1]!)).toMatchObject({ email });
  const row = page.getByTestId(`user-row-${email}`);
  await expect(row).toContainText('Invited');
  await expect(row).toContainText('Admin');
});
