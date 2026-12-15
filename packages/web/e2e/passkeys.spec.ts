import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { expect, test, type APIRequestContext, type CDPSession, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * G36 passkeys against the live engine (design/m8-g36-g37-passkeys-google.md §6), with Chromium's virtual
 * authenticator over CDP (no real device, no prompt).
 *
 * The engine checks the page origin and relying-party ID (`WEBAUTHN_ORIGIN` / `WEBAUTHN_RP_ID`, else its
 * `BASE_URL`), and a passkey cannot be bound to an IP address. So the page runs on `E2E_PASSKEY_ORIGIN` (default:
 * the web base URL with 127.0.0.1 written as localhost); when that is not where the web app listens, every
 * request to it is answered from `WEB_BASE_URL` (the dev server, whose /api proxy reaches the engine).
 */
const webBase = (process.env.WEB_BASE_URL ?? 'http://localhost:5180').replace(/\/$/, '');
const passkeyOrigin = new URL(process.env.E2E_PASSKEY_ORIGIN ?? webBase.replace('127.0.0.1', 'localhost'))
  .origin;

test.use({ baseURL: passkeyOrigin });

async function servePageFromWeb(page: Page) {
  if (passkeyOrigin === new URL(webBase).origin) return;
  await page.route(`${passkeyOrigin}/**`, async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: `${webBase}${url.pathname}${url.search}` });
    await route.fulfill({ response });
  });
}

async function virtualAuthenticator(page: Page): Promise<{ cdp: CDPSession; authenticatorId: string }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { cdp, authenticatorId };
}

const signOut = async (page: Page) => {
  await page.getByRole('button', { name: 'Your profile' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
};

const openSecurity = async (page: Page) => {
  await page.getByRole('button', { name: 'Your profile' }).click();
  await page.getByRole('menuitem', { name: 'Sign-in & security' }).click();
  await expect(page.getByRole('heading', { name: 'Sign-in & security' })).toBeVisible();
};

const storedSession = (page: Page) =>
  page.evaluate(
    () => JSON.parse(localStorage.getItem('evenbooks.session') ?? 'null') as { email?: string } | null,
  );

let api: APIRequestContext;
test.beforeAll(async ({ playwright }) => {
  // Engine calls from the test itself go to the web app's address (its /api proxy), not the passkey origin.
  api = await playwright.request.newContext({ baseURL: webBase });
});
test.afterAll(async () => {
  await api.dispose();
});

test('an unknown passkey on the sign-in page gets our message', async ({ page }) => {
  await servePageFromWeb(page);
  const { cdp, authenticatorId } = await virtualAuthenticator(page);
  // A discoverable passkey for this site that the engine has never seen.
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  await cdp.send('WebAuthn.addCredential', {
    authenticatorId,
    credential: {
      credentialId: randomBytes(16).toString('base64'),
      isResidentCredential: true,
      rpId: new URL(passkeyOrigin).hostname,
      privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
      userHandle: Buffer.from('999999').toString('base64'),
      signCount: 0,
    },
  });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'That passkey is not registered here. Use your password instead.',
  );
  await expect(page).toHaveURL(/\/login/);
});

test('passkeys: add, rename, sign in with it, use it as the second step, remove it', async ({ page }) => {
  await servePageFromWeb(page);
  const { email, password } = await newCompany(api, page, { once: true });
  const { cdp, authenticatorId } = await virtualAuthenticator(page);
  const dialog = page.getByRole('dialog');

  // --- Add on Sign-in & security (the first two-step method: recovery codes are shown once) -------------------
  await page.goto('/dashboard');
  await openSecurity(page);
  await expect(page.getByText('No passkeys yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await dialog.getByLabel('Name for this passkey').fill('E2E laptop');
  await dialog.getByLabel('Your password').fill(password);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  const codes = page.getByRole('list', { name: 'Recovery codes' });
  await expect(codes.locator('li')).toHaveCount(10);
  await page.getByRole('checkbox', { name: /I saved my recovery codes/ }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
  const rows = page.getByTestId('passkey-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('E2E laptop');
  await expect(rows.first()).toContainText('Never used');
  const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
  expect(credentials).toHaveLength(1);
  expect(credentials[0]!.isResidentCredential).toBe(true);

  // --- Rename ----------------------------------------------------------------------------------------------------
  await page.getByRole('button', { name: 'Rename E2E laptop' }).click();
  await page.getByLabel('Passkey name').fill('E2E desk');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(rows.first()).toContainText('E2E desk');

  // --- Sign out, then sign in with the passkey alone (no email typed, no second step) ---------------------------
  await signOut(page);
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  expect((await storedSession(page))?.email).toBe(email);

  // --- Password sign-in now asks for a second step; the passkey answers it ----------------------------------------
  await signOut(page);
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/login\/verify/);
  await expect(page.getByText(/classic app/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Use a passkey' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  expect((await storedSession(page))?.email).toBe(email);

  // --- Remove it (confirmed with the passkey itself): two-step turns off, this session keeps going ---------------
  await openSecurity(page);
  await expect(rows.first()).toContainText('Last used');
  await page.getByRole('button', { name: 'Remove E2E desk' }).click();
  await dialog.getByLabel('Your password').fill(password);
  await expect(dialog.getByRole('radio', { name: 'A passkey you already have' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText(/Two-step verification is off/).first()).toBeVisible();
  await expect(page.getByText('No passkeys yet.')).toBeVisible();
  // Still signed in with the fresh token: a reload stays on the page.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign-in & security' })).toBeVisible();

  // --- Password alone works again ----------------------------------------------------------------------------------
  await signOut(page);
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard/);
});
