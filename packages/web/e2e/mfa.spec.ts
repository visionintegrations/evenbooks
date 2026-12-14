import { expect, test, type Page } from '@playwright/test';
import { freshTotp, newCompany } from './session';

/**
 * M8b two-step sign-in against the live engine (design/m8-security-mfa.md §4 "M8b MFA web"). Codes are computed
 * in the test from the key shown on the setup screen. Invented names only.
 */

const openSecurity = async (page: Page) => {
  await page.getByRole('button', { name: 'Your profile' }).click();
  await page.getByRole('menuitem', { name: 'Sign-in & security' }).click();
  await expect(page.getByRole('heading', { name: 'Sign-in & security' })).toBeVisible();
};

const openAdvancedSettings = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Account and settings' }).click();
  await page.getByRole('tab', { name: 'Advanced' }).click();
  await expect(page.getByRole('region', { name: 'Security', exact: true })).toBeVisible();
};

const setRequired = async (page: Page, on: boolean) => {
  const security = page.getByRole('region', { name: 'Security', exact: true });
  await security.getByRole('button', { name: 'Edit Security' }).click();
  const box = page.getByRole('checkbox', { name: 'Require two-step verification for everyone' });
  if ((await box.getAttribute('aria-checked')) !== String(on)) await box.click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(security).toContainText(on ? 'On for everyone' : 'Off');
};

const signOut = async (page: Page) => {
  await page.getByRole('button', { name: 'Your profile' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
};

const signInWithPassword = async (page: Page, email: string, password: string) => {
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/login\/verify/);
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
};

test('two-step: set up, sign in with a code and a recovery code, company rule, admin reset, turn off', async ({
  page,
  request,
}) => {
  // Each new code must come from a later 30-second step than the last one the engine accepted.
  test.setTimeout(600_000);
  const { headers, email, password } = await newCompany(request, page, { once: true });
  const used = new Set<number>();

  // --- Set up from Sign-in & security -------------------------------------------------------------------------
  await page.goto('/dashboard');
  await openSecurity(page);
  await expect(page.getByTestId('two-step-status')).toContainText('Off');
  await page.getByRole('button', { name: 'Set up two-step verification' }).click();
  await expect(page.getByTestId('two-step-qr').locator('svg')).toBeVisible();
  const secret = (await page.getByTestId('two-step-secret').textContent())!.replace(/\s+/g, '');
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
  // The code field submits itself at the sixth digit.
  await page.getByLabel('Code from your app').fill(await freshTotp(secret, used));
  const codeList = page.getByRole('list', { name: 'Recovery codes' });
  await expect(codeList.locator('li')).toHaveCount(10);
  const codes = await codeList.locator('li').allTextContents();
  const done = page.getByRole('button', { name: 'Done' });
  await expect(done).toBeDisabled();
  await page.getByRole('checkbox', { name: /I saved my recovery codes/ }).click();
  await done.click();
  await expect(page.getByTestId('two-step-status')).toContainText('On');
  await expect(page.getByTestId('two-step-status')).toContainText('10 recovery codes left');

  // --- Sign in with a code (a wrong one first) -----------------------------------------------------------------
  await signOut(page);
  await signInWithPassword(page, email, password);
  await page.getByLabel('6-digit code').fill('000000');
  await expect(page.getByRole('alert')).toContainText('That code didn’t work');
  await page.getByLabel('6-digit code').fill(await freshTotp(secret, used));
  await expect(page).toHaveURL(/\/dashboard/);

  // --- Sign in with a recovery code ---------------------------------------------------------------------------
  await signOut(page);
  await signInWithPassword(page, email, password);
  await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
  await page.getByLabel('Recovery code').fill(codes[0]!.toUpperCase());
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await openSecurity(page);
  await expect(page.getByTestId('two-step-status')).toContainText('9 recovery codes left');

  // --- New recovery codes: shown straight after confirming, closed only once saved ------------------------------
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Make new recovery codes' }).click();
  await dialog.getByLabel('Your password').fill(password);
  await dialog.getByRole('button', { name: 'Use a recovery code instead' }).click();
  await dialog.getByLabel('Recovery code').fill(codes[1]!);
  await dialog.getByRole('button', { name: 'Make new codes' }).click();
  const newList = page.getByRole('dialog', { name: 'Your new recovery codes' }).getByRole('list', {
    name: 'Recovery codes',
  });
  await expect(newList.locator('li')).toHaveCount(10);
  const newCodes = await newList.locator('li').allTextContents();
  expect(newCodes).not.toContain(codes[2]);
  await page.getByRole('checkbox', { name: /I saved my recovery codes/ }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('two-step-status')).toContainText('10 recovery codes left');

  // --- Admin: require two-step for everyone ---------------------------------------------------------------------
  await openAdvancedSettings(page);
  await setRequired(page, true);
  expect((await (await request.get('/api/organization/two-factor', { headers })).json()).required).toBe(true);
  const me = page.getByTestId(`member-${email}`);
  await expect(me).toContainText('On');
  // No reset for yourself (the self-service page does that).
  await expect(me.getByRole('button', { name: /Reset two-step/ })).toHaveCount(0);
  const activity = page.getByRole('region', { name: 'Sign-in activity' });
  await expect(activity).toContainText('Used a recovery code');
  await expect(activity).toContainText('Turned on two-step');

  // --- Turning it off is refused while the company requires it -----------------------------------------------
  await openSecurity(page);
  await page.getByRole('button', { name: 'Turn off' }).click();
  await dialog.getByLabel('Your password').fill(password);
  await dialog.getByLabel('Code from your authenticator app').fill(await freshTotp(secret, used));
  await dialog.getByRole('button', { name: 'Turn off' }).click();
  await expect(dialog.getByRole('alert')).toContainText('can’t be turned off');
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await openAdvancedSettings(page);
  await setRequired(page, false);

  // --- Turn off with a recovery code; other sessions end, this one keeps going ----------------------------------
  await openSecurity(page);
  await page.getByRole('button', { name: 'Turn off' }).click();
  await dialog.getByLabel('Your password').fill(password);
  await dialog.getByRole('button', { name: 'Use a recovery code instead' }).click();
  await dialog.getByLabel('Recovery code').fill(newCodes[0]!);
  await dialog.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByTestId('two-step-status')).toContainText('Off');
  const old = await request.get('/api/auth/two-factor', { headers });
  expect(old.status()).toBe(401);
  expect((await old.json()).code).toBe('SESSION_REVOKED');

  // --- Admin reset of a member (member list mocked: adding a second member needs the emailed invite token) ------
  let resetBody: unknown = null;
  await page.route('**/api/ob/users/security', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.users.push({
      user_id: 990001,
      email: 'pat.lee@example.com',
      first_name: 'Pat',
      last_name: 'Lee',
      two_factor_enabled: resetBody === null,
      methods: resetBody === null ? ['totp'] : [],
      recovery_codes_remaining: resetBody === null ? 7 : 0,
      last_sign_in_at: null,
    });
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/ob/users/990001/two-factor/reset', async (route) => {
    resetBody = route.request().postDataJSON();
    await route.fulfill({ json: { reset: true } });
  });
  await openAdvancedSettings(page);
  await page.getByRole('button', { name: 'Reset two-step for Pat Lee' }).click();
  // The admin has no two-step now, so only the password is asked for.
  await expect(dialog.getByLabel('Code from your authenticator app')).toHaveCount(0);
  await dialog.getByLabel('Your password').fill(password);
  await dialog.getByRole('button', { name: 'Reset two-step' }).click();
  await expect(page.getByText('Two-step verification was reset for Pat Lee.')).toBeVisible();
  expect(resetBody).toEqual({ password });
  await expect(page.getByTestId('member-pat.lee@example.com')).toContainText('Not set up');
  await page.unroute('**/api/ob/users/security');

  // --- Sign out everywhere -------------------------------------------------------------------------------------
  await openSecurity(page);
  await page.getByRole('region', { name: 'Sign out everywhere' }).getByRole('button').click();
  await dialog.getByRole('button', { name: 'Sign out everywhere' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText('You are signed out on every device, this one included.')).toBeVisible();
});
