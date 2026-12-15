import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { MAILPIT_URL, mailedAuthPath } from './mailbox';
import { newCompany } from './session';

/**
 * M8 P5b Manage users (design/m8-p5-users-profile.md "P5b tests") against a live engine: invite, resend and cancel,
 * the role editor, and, with a mailbox (MAILPIT_URL), accept → change role → inactive/active → delete and a Staff
 * member's read-only view. Invented names and example.test addresses only.
 */
test.setTimeout(600_000);

const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

type Res = Awaited<ReturnType<APIRequestContext['post']>>;
const ok = async (res: Res, what: string) => {
  const text = await res.text();
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${text}`);
  return text.trim() ? JSON.parse(text) : {};
};

async function openManageUsers(page: Page) {
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Manage users' }).click();
  await expect(page).toHaveURL(/\/settings\/users$/);
  await expect(page.getByRole('heading', { name: 'Manage users' })).toBeVisible();
}

async function invite(page: Page, email: string, role?: string) {
  await page.getByRole('button', { name: 'Add user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite a user' });
  await dialog.getByLabel('Email').fill(email);
  if (role) await dialog.getByLabel('Role').selectOption({ label: role });
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText(`Invitation sent to ${email}`)).toBeVisible();
  await expect(page.getByTestId(`user-row-${email}`)).toContainText('Invited');
}

async function rowMenu(page: Page, email: string, item: string) {
  const row = page.getByTestId(`user-row-${email}`);
  await row.getByRole('button', { name: /^More actions for/ }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

/** Accepts the mailed invitation through the public API and returns the new member's API headers. */
async function acceptByMail(request: APIRequestContext, email: string, since: string, password: string) {
  const link = await mailedAuthPath(request, email, { after: since, prefix: '/auth/invite/' });
  const token = link.match(/^\/auth\/invite\/([^/]+)\/accept$/)?.[1];
  expect(token).toBeTruthy();
  await ok(
    await request.post(`/api/invite/accept/${token}`, {
      data: { first_name: 'Sam', last_name: 'Reed', password },
    }),
    'accept invite',
  );
  const s = await ok(await request.post('/api/auth/signin', { data: { email, password } }), 'member signin');
  return { s, headers: { authorization: `Bearer ${s.access_token}`, 'organization-id': s.organization_id } };
}

async function pageAs(
  browser: Browser,
  s: { access_token: string; organization_id: string; user_id?: number },
  email: string,
) {
  const context = await browser.newContext();
  const session = {
    mode: 'api',
    token: s.access_token,
    organizationId: s.organization_id,
    userId: s.user_id,
    email,
  };
  await context.addInitScript(
    (value) => localStorage.setItem('evenbooks.session', value),
    JSON.stringify(session),
  );
  return { context, page: await context.newPage() };
}

test('owner invites, resend waits, cancels; owner badge and two-step column', async ({ page, request }) => {
  await newCompany(request, page);
  await openManageUsers(page);

  const ownerRow = page.locator('tr', { has: page.getByText('Owner', { exact: true }) });
  await expect(ownerRow).toContainText('Web Tester');
  await expect(page.getByRole('link', { name: 'Manage two-step' })).toHaveAttribute(
    'href',
    '/settings?tab=advanced',
  );

  const email = `p5b.invite.${tag()}@example.test`;
  await invite(page, email);

  // A resend right after the invitation is refused with the wait message.
  await rowMenu(page, email, 'Resend invitation');
  await expect(page.getByText(/Wait a few minutes, then send it again/)).toBeVisible();

  // Inviting the same email again is refused on the email field.
  await page.getByRole('button', { name: 'Add user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite a user' });
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(
    dialog.getByText('Someone with this email is already a user or has an invitation.'),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await rowMenu(page, email, 'Cancel invitation');
  await page
    .getByRole('dialog', { name: 'Cancel invitation' })
    .getByRole('button', { name: 'Cancel invitation' })
    .click();
  await expect(page.getByText(`Invitation to ${email} cancelled`)).toBeVisible();
  await expect(page.getByTestId(`user-row-${email}`)).toHaveCount(0);
});

test('role editor: create, built-in read-only, delete disabled while in use', async ({ page, request }) => {
  await newCompany(request, page);
  await openManageUsers(page);
  await page.getByRole('tab', { name: 'Roles' }).click();

  await page.getByRole('link', { name: 'View Admin' }).click();
  await expect(page.getByText('This is a built-in role, so it can’t be changed.')).toBeVisible();
  await expect(page.getByText(/Full access to everything/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save role' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back' }).click();

  const name = `Bookkeeper ${tag()}`;
  await page.getByRole('button', { name: 'New role' }).click();
  await expect(page.getByRole('heading', { name: 'New role' })).toBeVisible();
  await page.getByLabel('Role name').fill(name);
  await page.getByLabel('Description').fill('Sends invoices');
  await page.getByLabel('Find a permission').fill('invoices');
  const invoices = page.getByRole('group', { name: 'Invoices', exact: true });
  for (const box of await invoices.getByRole('checkbox').all()) {
    if ((await box.getAttribute('data-state')) === 'checked') await box.click();
  }
  await invoices.getByRole('checkbox', { name: 'Invoices: View', exact: true }).click();
  await invoices.getByRole('checkbox', { name: 'Invoices: Create', exact: true }).click();
  await expect(invoices.getByRole('checkbox', { name: 'Invoices: Full access' })).toHaveAttribute(
    'data-state',
    'indeterminate',
  );
  await page.getByRole('button', { name: 'Save role' }).click();
  await expect(page.getByText(`Role “${name}” saved`)).toBeVisible();
  const roleRow = page.getByTestId(`role-row-${name}`);
  await expect(roleRow).toContainText('Custom');

  // Stored as ticked: re-open and check the grid kept View and Create on Invoices.
  await roleRow.getByRole('link', { name: `Edit ${name}` }).click();
  await expect(page.getByRole('heading', { name: 'Edit role' })).toBeVisible();
  const again = page.getByRole('group', { name: 'Invoices', exact: true });
  await expect(again.getByRole('checkbox', { name: 'Invoices: View', exact: true })).toHaveAttribute(
    'data-state',
    'checked',
  );
  await expect(again.getByRole('checkbox', { name: 'Invoices: Create', exact: true })).toHaveAttribute(
    'data-state',
    'checked',
  );
  await expect(again.getByRole('checkbox', { name: 'Invoices: Delete', exact: true })).toHaveAttribute(
    'data-state',
    'unchecked',
  );
  await page.getByRole('button', { name: 'Cancel' }).click();

  // A role someone holds (here a pending invitation) can't be deleted.
  await page.getByRole('tab', { name: 'Users' }).click();
  await invite(page, `p5b.role.${tag()}@example.test`, name);
  await page.getByRole('tab', { name: 'Roles' }).click();
  await page
    .getByTestId(`role-row-${name}`)
    .getByRole('button', { name: `More actions for ${name}` })
    .click();
  await expect(page.getByRole('menuitem', { name: /Delete/ })).toHaveAttribute('data-disabled', '');
});

test('a cancelled invitation link stops working', async ({ page, request }) => {
  test.skip(!MAILPIT_URL, 'MAILPIT_URL is not set: no mailbox to read the invitation from.');
  await newCompany(request, page);
  await openManageUsers(page);

  const t = tag();
  const email = `p5b.cancelled.${t}@example.test`;
  const since = new Date(Date.now() - 5_000).toISOString();
  await invite(page, email);
  const link = await mailedAuthPath(request, email, { after: since, prefix: '/auth/invite/' });
  const token = link.match(/^\/auth\/invite\/([^/]+)\/accept$/)?.[1];
  expect(token).toBeTruthy();

  // Before cancelling, the mailed token is valid.
  await ok(await request.get(`/api/invite/check/${token}`), 'check invite before cancel');

  await rowMenu(page, email, 'Cancel invitation');
  await page
    .getByRole('dialog', { name: 'Cancel invitation' })
    .getByRole('button', { name: 'Cancel invitation' })
    .click();
  await expect(page.getByText(`Invitation to ${email} cancelled`)).toBeVisible();

  // After cancelling, the same token is refused for both checking and accepting.
  const check = await request.get(`/api/invite/check/${token}`);
  expect(check.ok()).toBe(false);
  const accept = await request.post(`/api/invite/accept/${token}`, {
    data: { first_name: 'Lee', last_name: 'Park', password: `Pw-${t}-cancelled` },
  });
  expect(accept.ok()).toBe(false);
});

test('accept, change role, inactive and active again, delete; Staff sees read-only', async ({
  browser,
  page,
  request,
}) => {
  test.skip(!MAILPIT_URL, 'MAILPIT_URL is not set: no mailbox to read the invitation from.');
  const { headers } = await newCompany(request, page);
  await openManageUsers(page);

  const t = tag();
  const email = `p5b.member.${t}@example.test`;
  const password = `Pw-${t}-member`;
  const since = new Date(Date.now() - 5_000).toISOString();
  await invite(page, email, 'Staff');
  const member = await acceptByMail(request, email, since, password);

  await page.reload();
  const row = page.getByTestId(`user-row-${email}`);
  await expect(row).toContainText('Sam Reed');
  await expect(row).toContainText('Active');

  // The Staff member sees the list read-only.
  const staff = await pageAs(browser, member.s, email);
  await staff.page.goto('/settings/users');
  await expect(staff.page.getByRole('note')).toContainText('Only an admin can add or change users.');
  await expect(staff.page.getByRole('button', { name: 'Add user' })).toBeDisabled();
  await expect(staff.page.getByRole('button', { name: /^Edit Web Tester/ })).toBeDisabled();
  await expect(staff.page.getByRole('button', { name: 'Edit Sam Reed' })).toBeEnabled();
  await staff.context.close();

  // Two custom roles: one grants bills, the other grants invoices only. The seeded Staff role is not used as
  // the baseline because its seeded abilities are lowercase ('view') and the engine checks 'View', so Staff is
  // refused bills already.
  const billsRoleName = `Bills ${t}`;
  const roleName = `Clerk ${t}`;
  for (const [name, description, subject] of [
    [billsRoleName, 'Bills only', 'Bill'],
    [roleName, 'Invoices only', 'SaleInvoice'],
  ]) {
    await ok(
      await request.post('/api/roles', {
        headers,
        data: {
          role_name: name,
          role_description: description,
          permissions: [{ subject, ability: 'View', value: true }],
        },
      }),
      `create role ${name}`,
    );
  }
  const changeRole = async (label: string) => {
    await page.reload();
    await row.getByRole('button', { name: 'Edit Sam Reed' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit user' });
    await expect(edit.getByLabel('Email')).toBeDisabled();
    await edit.getByLabel('Role').selectOption({ label });
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(row).toContainText(label);
  };

  // Before the change to the invoices-only role, the same bills request succeeds for the member, so the 403
  // below comes from the role change and not from anything else about the member or the request.
  await changeRole(billsRoleName);
  const billsBefore = await request.get('/api/bills?page_size=1', { headers: member.headers });
  expect(billsBefore.status()).toBe(200);

  // Change the role to the invoices-only one.
  await changeRole(roleName);

  // The engine enforces the custom role for the member: invoices (granted) load, and the bills request that
  // succeeded under the bills role is now refused.
  const invoicesAsMember = await request.get('/api/sale-invoices?page_size=1', { headers: member.headers });
  expect(invoicesAsMember.status()).toBe(200);
  const billsAsMember = await request.get('/api/bills?page_size=1', { headers: member.headers });
  expect(billsAsMember.status()).toBe(403);

  // Inactive: the member can no longer sign in; active again: they can.
  await rowMenu(page, email, 'Make inactive');
  await page
    .getByRole('dialog', { name: 'Make inactive' })
    .getByRole('button', { name: 'Make inactive' })
    .click();
  await expect(row).toContainText('Inactive');
  const refused = await request.post('/api/auth/signin', { data: { email, password } });
  expect(refused.ok()).toBe(false);
  await rowMenu(page, email, 'Make active');
  await expect(row).toContainText('Active');
  await ok(await request.post('/api/auth/signin', { data: { email, password } }), 'signin after activate');

  await rowMenu(page, email, 'Delete user');
  await page
    .getByRole('dialog', { name: 'Delete user' })
    .getByRole('button', { name: 'Delete user' })
    .click();
  await expect(page.getByTestId(`user-row-${email}`)).toHaveCount(0);
});
