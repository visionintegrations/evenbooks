import { expect, test } from '@playwright/test';
import { newCompany } from './session';

/**
 * M8 P5b My profile (design/m8-p5-users-profile.md "P5b tests") against a live engine: change your name and see it
 * in the profile menu, change your password (wrong current password first), and the Sign-in & security link.
 */
test.setTimeout(600_000);

test('change name from the profile menu; the menu header shows it', async ({ page, request }) => {
  await newCompany(request, page);
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Your profile' }).click();
  await expect(page.getByTestId('profile-menu-name')).toHaveText('Web Tester');
  await page.getByRole('menuitem', { name: 'Profile' }).click();
  await expect(page).toHaveURL(/\/account\/profile$/);
  await expect(page.getByRole('heading', { name: 'My profile' })).toBeVisible();

  await page.getByRole('region', { name: 'Name' }).getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('First name').fill('Morgan');
  await page.getByLabel('Last name').fill('Lane');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('profile-name')).toHaveText('Morgan Lane');

  await page.getByRole('button', { name: 'Your profile' }).click();
  await expect(page.getByTestId('profile-menu-name')).toHaveText('Morgan Lane');
  await page.keyboard.press('Escape');

  await page.getByRole('link', { name: /Sign-in & security/ }).click();
  await expect(page).toHaveURL(/\/account\/security$/);
});

test('change password: wrong current password, then success keeps this tab signed in', async ({
  page,
  request,
}) => {
  // `once`: the password change swaps the token, so later page loads must not seed the old one again.
  const { headers, email, password } = await newCompany(request, page, { once: true });
  await page.goto('/account/profile');
  const section = page.getByRole('region', { name: 'Password' });

  await section.getByRole('button', { name: 'Change password' }).click();
  await section.getByLabel('Current password').fill('not-my-password-1');
  await section.getByLabel('New password', { exact: true }).fill('a-new-password-2');
  await section.getByLabel('Confirm new password').fill('a-new-password-2');
  await section.getByRole('button', { name: 'Save password' }).click();
  await expect(section.getByText('Your current password isn’t right.')).toBeVisible();

  const next = `${password}-new`;
  await section.getByLabel('Current password').fill(password);
  await section.getByLabel('New password', { exact: true }).fill(next);
  await section.getByLabel('Confirm new password').fill(next);
  await section.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('region', { name: 'Password' }).getByText('Password changed')).toBeVisible({
    timeout: 30_000,
  });

  // This tab still works after a navigation.
  await page.goto('/settings/users');
  await expect(page.getByRole('heading', { name: 'Manage users' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Users' })).toContainText(email);
  await expect(page).toHaveURL(/\/settings\/users$/);

  // The token from before the change is dead; the new password signs in and the old one doesn't.
  const old = await request.get('/api/auth/account', { headers });
  expect(old.status()).toBe(401);
  expect((await request.post('/api/auth/signin', { data: { email, password: next } })).ok()).toBe(true);
  expect((await request.post('/api/auth/signin', { data: { email, password } })).ok()).toBe(false);
});
