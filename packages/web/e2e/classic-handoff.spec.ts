import { expect, test, type Page } from '@playwright/test';
import { newCompany } from './session';

/**
 * M8 web image, PR 3 (design/m8-web-image.md, decision 9): signing in on the web app also signs in the classic app
 * served at /classic, so links into /classic are not a dead end; signing out of web signs classic out.
 * Needs the stack behind Envoy (WEB_BASE_URL at the proxy) with a web image built with VITE_CLASSIC_HANDOFF=true
 * (the image default) and classic built for /classic/. Skips where /classic/ is not the classic app (the web dev
 * server answers it with its own index.html); with E2E_REQUIRE_CLASSIC=1 (live slot runs) that fails instead.
 */
test.setTimeout(600_000);

const CLASSIC_COOKIES = ['token', 'organization_id', 'tenant_id', 'authenticated_user_id'];

/** Classic sends a signed-out visitor to its own sign-in page (/classic/auth/login) once it has booted. */
async function expectClassicSignedIn(page: Page, path: RegExp) {
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveURL(path);
  await expect(page).not.toHaveURL(/\/classic\/auth\//);
}

test('web sign-in reaches /classic signed in; web sign-out signs classic out', async ({ page, request }) => {
  const res = await request.get('/classic/');
  const html = res.ok() ? await res.text() : '';
  const isClassic = html.includes('/classic/assets/');
  if (!isClassic && process.env.E2E_REQUIRE_CLASSIC === '1')
    throw new Error(
      '/classic/ is not served by the classic app here, but E2E_REQUIRE_CLASSIC=1 requires it.',
    );
  test.skip(!isClassic, '/classic/ is not served by the classic app here');

  // A company to sign in to. Its helper seeds a web session into the page it gets, so give it a scratch page.
  const scratch = await page.context().newPage();
  const { email, password } = await newCompany(request, scratch);
  await scratch.close();

  // Sign in through the web form, the way a person does.
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
  const names = (await page.context().cookies()).map((c) => c.name);
  expect(names).toEqual(expect.arrayContaining(CLASSIC_COOKIES));

  // A classic page under /classic opens signed in (passkeys are managed in the web app since G36).
  await page.goto('/classic/preferences/general');
  await expectClassicSignedIn(page, /\/classic\/preferences\/general/);

  // The classic root opens signed in too.
  await page.goto('/classic/');
  await expectClassicSignedIn(page, /\/classic\//);

  // Sign out of web: classic's cookies go, and classic asks for sign-in again.
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Your profile' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  const left = (await page.context().cookies()).map((c) => c.name);
  for (const name of CLASSIC_COOKIES) expect(left).not.toContain(name);
  await page.goto('/classic/');
  await expect(page).toHaveURL(/\/classic\/auth\/login/, { timeout: 60_000 });
});
