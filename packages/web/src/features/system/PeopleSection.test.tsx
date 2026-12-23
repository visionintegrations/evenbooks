import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Person, PersonCompany } from '@/data/engine/system-people';
import { ApiError } from '@/lib/api/errors';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine, type Route } from '@/test/stub-engine';
import { PeopleSection } from './PeopleSection';
import { filterPeople, isOnlyAdmin, peopleErrorMessage } from './people-logic';

const ADMIN = { id: 1, name: 'Admin' };
const STAFF = { id: 2, name: 'Staff' };

/** As the server writes them (snake_case). */
const link = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  state: 'active',
  is_owner: false,
  role: STAFF,
  member_state: 'active',
  ...extra,
});

const person = (id: number, first: string, extra: Record<string, unknown> = {}) => ({
  id,
  first_name: first,
  last_name: 'Doe',
  email: `${first.toLowerCase()}@example.test`,
  email_confirmed: true,
  active: true,
  default_company_id: null,
  companies: [] as unknown[],
  ...extra,
});

const company = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  created_at: null,
  member_count: 1,
  last_sign_in_at: null,
  state: 'active',
  suspension: null,
  ...extra,
});

const err = (status: number, type: string) => ({
  status,
  body: { errors: [{ statusCode: status, type, message: 'raw server text' }] },
});

const ok = () => ({ body: { person: {} } });

function engine(people: unknown[] | (() => unknown[]), over: Record<string, Route> = {}) {
  const base: Record<string, Route> = {
    'GET /api/ob/system/people': () => ({
      body: { people: typeof people === 'function' ? people() : people },
    }),
    'GET /api/ob/system/companies': () => ({
      body: {
        companies: [
          company(10, 'Birch Cafe'),
          company(11, 'Cedar Works'),
          company(12, 'Dune Ltd', { suspension: { suspended_at: '2026-12-01T00:00:00Z', reason: 'x' } }),
        ],
      },
    }),
  };
  for (const id of [10, 11, 12])
    base[`GET /api/ob/system/companies/${id}/roles`] = () => ({
      body: {
        roles: [
          { ...ADMIN, is_admin: true },
          { ...STAFF, is_admin: false },
        ],
      },
    });
  const routes = { ...base, ...over };
  return stubEngine((req, body) => routes[`${req.method} ${new URL(req.url).pathname}`]?.(req, body));
}

const open = () => renderRoute(PeopleSection);
const writes = (calls: ReturnType<typeof engine>) => calls.filter((c) => c.method !== 'GET');
const click = async (name: string) => userEvent.setup().click(await screen.findByRole('button', { name }));
const dialog = () => within(screen.getByRole('dialog'));
const submit = (name: string) => dialog().getByRole('button', { name });
/** Picks an option once the dialog has loaded it. */
async function choose(label: string, option: string) {
  const select = dialog().getByLabelText(label);
  await within(select).findByRole('option', { name: option });
  await userEvent.setup().selectOptions(select, option);
}

beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'op@example.test' }));
afterEach(() => {
  setSession(null);
  vi.unstubAllGlobals();
});

describe('People: the list', () => {
  it('shows each person with companies, roles, login state and default, and no ids', async () => {
    engine([
      person(501, 'Ann', {
        default_company_id: 10,
        companies: [link(10, 'Birch Cafe', { role: ADMIN, is_owner: true })],
      }),
      person(502, 'Bea', { active: false, email_confirmed: false }),
    ]);
    open();
    const ann = (await screen.findByRole('heading', { name: /Ann Doe/ })).closest('li')!;
    expect(ann).toHaveTextContent('ann@example.test');
    expect(ann).toHaveTextContent('Default company: Birch Cafe');
    expect(ann).toHaveTextContent('Birch Cafe: Admin (owner)');
    const bea = screen.getByRole('heading', { name: /Bea Doe/ }).closest('li')!;
    expect(bea).toHaveTextContent('Login deactivated');
    expect(bea).toHaveTextContent('Email not confirmed');
    expect(bea).toHaveTextContent('In no company.');
    expect(screen.getByRole('list', { name: 'People' }).textContent).not.toMatch(/50[12]/);
  });

  it('finds people by name or email', async () => {
    engine([person(1, 'Ann'), person(2, 'Bea', { email: 'zed@other.test' })]);
    open();
    const search = await screen.findByLabelText('Search by name or email');
    const user = userEvent.setup();
    await user.type(search, 'other.test');
    expect(screen.queryByRole('heading', { name: /Ann/ })).toBeNull();
    expect(screen.getByRole('heading', { name: /Bea/ })).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, 'ann d');
    expect(screen.getByRole('heading', { name: /Ann/ })).toBeInTheDocument();
    await user.type(search, 'zzz');
    expect(screen.getByText('Nobody matches that search.')).toBeInTheDocument();
  });

  it('disables what can’t work, and says why', async () => {
    engine([
      person(1, 'Ann', { active: false, companies: [link(10, 'Birch Cafe', { member_state: 'inactive' })] }),
      person(2, 'Own', { companies: [link(11, 'Cedar Works', { role: ADMIN, is_owner: true })] }),
      person(3, 'Me', { email: 'OP@example.test', companies: [link(10, 'Birch Cafe')] }),
    ]);
    open();
    const button = async (name: string) => screen.findByRole('button', { name });
    expect(await button('Add Ann Doe to a company')).toBeDisabled();
    expect(await button('Change the role of Ann Doe in Birch Cafe')).toBeDisabled();
    expect(await button('Give access back to Ann Doe in Birch Cafe')).toBeDisabled();
    expect(await button('Remove Ann Doe from Birch Cafe')).toBeEnabled();
    expect(await button('Activate the login of Ann Doe')).toBeEnabled();
    expect(await button('Set the default company of Ann Doe')).toBeDisabled();
    expect(await button('Remove Own Doe from Cedar Works')).toBeDisabled();
    expect(await button('Change the role of Own Doe in Cedar Works')).toBeDisabled();
    expect(await button('Deactivate the login of Me Doe')).toBeDisabled();
    expect(await button('Remove Me Doe from Birch Cafe')).toBeDisabled();
    expect(screen.getByText(/owner of a company can’t be removed/)).toBeInTheDocument();
    expect(screen.getByText(/You can’t remove yourself/)).toBeInTheDocument();
  });
});

describe('People: changes', () => {
  it('adds to a company with a role; a suspended company can’t be chosen', async () => {
    const calls = engine([person(7, 'Ann', { companies: [link(10, 'Birch Cafe')] })], {
      'POST /api/ob/system/people/7/companies': ok,
    });
    open();
    await click('Add Ann Doe to a company');
    const companies = dialog().getByLabelText('Company');
    expect(await within(companies).findByRole('option', { name: 'Dune Ltd (suspended)' })).toBeDisabled();
    expect(within(companies).queryByRole('option', { name: 'Birch Cafe' })).toBeNull();
    expect(submit('Add to company')).toBeDisabled();
    await choose('Company', 'Cedar Works');
    await choose('Role', 'Staff');
    await userEvent.setup().click(submit('Add to company'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)[0]!.body).toEqual({ company_id: 11, role_id: 2 });
  });

  it('adds an unconfirmed email only when that is ticked', async () => {
    const calls = engine([person(7, 'Ann', { email_confirmed: false })], {
      'POST /api/ob/system/people/7/companies': ok,
    });
    open();
    await click('Add Ann Doe to a company');
    await choose('Company', 'Cedar Works');
    await choose('Role', 'Staff');
    expect(submit('Add to company')).toBeDisabled();
    await userEvent.setup().click(dialog().getByRole('checkbox', { name: /Add them anyway/ }));
    await userEvent.setup().click(submit('Add to company'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)[0]!.body).toEqual({
      company_id: 11,
      role_id: 2,
      accept_unconfirmed_email: true,
    });
  });

  it('offers to add anyway when the server says the email isn’t confirmed', async () => {
    let tries = 0;
    engine([person(7, 'Ann')], {
      'POST /api/ob/system/people/7/companies': () => (tries++ ? ok() : err(409, 'EMAIL_NOT_CONFIRMED')),
    });
    open();
    await click('Add Ann Doe to a company');
    await choose('Company', 'Cedar Works');
    await choose('Role', 'Staff');
    expect(dialog().queryByRole('checkbox')).toBeNull();
    await userEvent.setup().click(submit('Add to company'));
    expect(await dialog().findByRole('alert')).toHaveTextContent('hasn’t confirmed their email');
    await userEvent.setup().click(dialog().getByRole('checkbox'));
    await userEvent.setup().click(submit('Add to company'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('gives access back with the role they had', async () => {
    const calls = engine(
      [person(7, 'Ann', { companies: [link(10, 'Birch Cafe', { member_state: 'inactive' })] })],
      { 'POST /api/ob/system/people/7/companies': ok },
    );
    open();
    await click('Give access back to Ann Doe in Birch Cafe');
    await waitFor(() => expect(submit('Give access')).toBeEnabled());
    await userEvent.setup().click(submit('Give access'));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]!.body).toEqual({ company_id: 10, role_id: 2 });
  });

  it('changes a role, with a reason', async () => {
    const calls = engine([person(7, 'Ann', { companies: [link(10, 'Birch Cafe')] })], {
      'PUT /api/ob/system/people/7/companies/10': ok,
    });
    open();
    await click('Change the role of Ann Doe in Birch Cafe');
    expect(submit('Change role')).toBeDisabled();
    await choose('Role', 'Admin');
    await userEvent.setup().type(dialog().getByLabelText(/Reason/), ' Promoted ');
    await userEvent.setup().click(submit('Change role'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)[0]!.body).toEqual({ role_id: 1, reason: 'Promoted' });
  });

  it('won’t take the Admin role, the access or the login from the only Admin', async () => {
    engine([person(7, 'Ann', { companies: [link(10, 'Birch Cafe', { role: ADMIN })] })]);
    open();
    await click('Change the role of Ann Doe in Birch Cafe');
    await choose('Role', 'Staff');
    expect(await dialog().findByText(/only Admin of the company/)).toBeInTheDocument();
    expect(submit('Change role')).toBeDisabled();
    await userEvent.setup().click(submit('Cancel'));

    await click('Remove Ann Doe from Birch Cafe');
    await userEvent.setup().type(dialog().getByLabelText(/Type their email/), 'ann@example.test');
    expect(await dialog().findByText(/only Admin of Birch Cafe/)).toBeInTheDocument();
    expect(submit('Remove from company')).toBeDisabled();
    await userEvent.setup().click(submit('Cancel'));

    await click('Deactivate the login of Ann Doe');
    expect(await dialog().findByText(/only Admin of Birch Cafe/)).toBeInTheDocument();
    expect(submit('Deactivate login')).toBeDisabled();
  });

  it('removes only after the email is typed, and finishes a half-done removal', async () => {
    let gone = false;
    let tries = 0;
    const calls = engine(
      // As the server does it: the company is off the person's list once access has ended.
      () => [person(7, 'Ann', { companies: gone ? [] : [link(10, 'Birch Cafe')] })],
      {
        'PUT /api/ob/system/people/7/companies/10/remove': () => {
          gone = true;
          return tries++ ? ok() : err(503, 'REMOVAL_NOT_FINISHED');
        },
      },
    );
    open();
    await click('Remove Ann Doe from Birch Cafe');
    expect(submit('Remove from company')).toBeDisabled();
    await userEvent.setup().type(dialog().getByLabelText(/Type their email/), 'ann@example.test');
    await userEvent.setup().click(submit('Remove from company'));
    expect(await dialog().findByRole('alert')).toHaveTextContent('access has ended');
    expect(await screen.findByText('In no company.')).toBeInTheDocument();
    // Closed, the removal can still be finished.
    await userEvent.setup().click(submit('Cancel'));
    await click('Finish removing');
    await userEvent.setup().type(dialog().getByLabelText(/Type their email/), 'ann@example.test');
    await userEvent.setup().click(submit('Finish removing'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Finish removing' })).toBeNull();
    expect(writes(calls)).toHaveLength(2);
    expect(writes(calls)[1]!.body).toEqual({ confirm: 'ann@example.test' });
  });

  it('deactivates after the email is typed, and activates', async () => {
    const calls = engine([person(7, 'Ann'), person(8, 'Bea', { active: false })], {
      'PUT /api/ob/system/people/7/deactivate': ok,
      'PUT /api/ob/system/people/8/activate': ok,
    });
    open();
    await click('Deactivate the login of Ann Doe');
    expect(submit('Deactivate login')).toBeDisabled();
    await userEvent.setup().type(dialog().getByLabelText(/Type their email/), 'ann@example.test');
    await userEvent.setup().click(submit('Deactivate login'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await click('Activate the login of Bea Doe');
    await userEvent.setup().click(submit('Activate login'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls).map((c) => c.body)).toEqual([{ confirm: 'ann@example.test' }, {}]);
  });

  it('sets and clears the default company', async () => {
    const calls = engine(
      [
        person(7, 'Ann', {
          default_company_id: 10,
          companies: [link(10, 'Birch Cafe'), link(12, 'Dune Ltd', { state: 'suspended' })],
        }),
      ],
      { 'PUT /api/ob/system/people/7/default-company': ok },
    );
    open();
    await click('Set the default company of Ann Doe');
    const select = dialog().getByLabelText('Default company');
    expect(within(select).queryByRole('option', { name: /Dune/ })).toBeNull();
    expect(submit('Save')).toBeDisabled();
    await userEvent.setup().selectOptions(select, 'No default (chosen automatically)');
    await userEvent.setup().click(submit('Save'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(calls)[0]!.body).toEqual({ company_id: null });
  });

  it('shows a refusal in plain words and reads the list again', async () => {
    const calls = engine([person(7, 'Ann', { companies: [link(10, 'Birch Cafe')] })], {
      'PUT /api/ob/system/people/7/companies/10': () => err(409, 'PERSON_CHANGED'),
    });
    open();
    await click('Change the role of Ann Doe in Birch Cafe');
    await choose('Role', 'Admin');
    const reads = () => calls.filter((c) => c.path === '/api/ob/system/people').length;
    const before = reads();
    await userEvent.setup().click(submit('Change role'));
    expect(await dialog().findByRole('alert')).toHaveTextContent('check it, then try again');
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });
});

describe('people logic', () => {
  it('words every refusal without codes or the server’s own text', () => {
    const codes = [
      'REASON_TOO_LONG',
      'CONFIRMATION_MISMATCH',
      'COMPANY_NOT_FOUND',
      'COMPANY_SUSPENDED',
      'ROLE_NOT_FOUND',
      'LAST_ADMIN_REQUIRED',
      'OWNER_CANNOT_BE_REMOVED',
      'OWNER_MUST_STAY_ADMIN',
      'CANNOT_DELETE_SELF',
      'CANNOT_AUTHORIZED_USER_MUTATE_ROLE',
      'USER_HAS_ASSOCIATED_TRANSACTIONS',
      'PERSON_NOT_FOUND',
      'PERSON_INACTIVE',
      'COMPANY_NOT_READY',
      'COMPANY_BEING_DELETED',
      'ALREADY_MEMBER',
      'EMAIL_NOT_CONFIRMED',
      'CANNOT_DEACTIVATE_SELF',
      'COMPANY_NOT_USABLE',
      'COMPANY_NOT_READABLE',
      'PERSON_CHANGED',
      'NOT_A_MEMBER',
      'REMOVAL_NOT_FINISHED',
    ];
    for (const code of codes) {
      const text = peopleErrorMessage(new ApiError('raw server text', 409, [code]));
      expect(text, code).not.toMatch(/raw server|[A-Z]_[A-Z]/);
      expect(text.length, code).toBeGreaterThan(20);
    }
    for (const status of [500, 502, 503, 504]) {
      const text = peopleErrorMessage(new ApiError('raw server text', status));
      expect(text, String(status)).toContain('may or may not have been saved');
      expect(text, String(status)).toContain('Reload the page and check');
      expect(text, String(status)).not.toContain('nothing was changed');
    }
    const read = peopleErrorMessage(new ApiError('raw server text', 500), 'read');
    expect(read).toContain('couldn’t be loaded');
    expect(read).not.toMatch(/saved|changed|raw server/);
  });

  it('counts another Admin only when their login is active too', () => {
    const mine = { id: 10, memberState: 'active', role: ADMIN } as PersonCompany;
    const p = (id: number, active: boolean) => ({ id, active, companies: [mine] }) as Person;
    const roles = [{ ...ADMIN, isAdmin: true }];
    expect(isOnlyAdmin(p(1, true), 10, [p(1, true), p(2, false)], roles)).toBe(true);
    expect(isOnlyAdmin(p(1, true), 10, [p(1, true), p(2, true)], roles)).toBe(false);
    expect(isOnlyAdmin(p(1, true), 10, [p(1, true)], undefined)).toBe(false);
  });

  it('sorts by name, falling back to the email', () => {
    const p = (firstName: string | null, email: string) => ({ firstName, lastName: null, email }) as Person;
    expect(filterPeople([p('Zoe', 'z@x.test'), p(null, 'amy@x.test')], '').map((x) => x.email)).toEqual([
      'amy@x.test',
      'z@x.test',
    ]);
  });
});

describe('People: focus after a change', () => {
  it('goes to the search box when the button that opened the dialog leaves with the change', async () => {
    let companies = [link(10, 'Birch Cafe')];
    engine(() => [person(1, 'Ann', { companies })], {
      'PUT /api/ob/system/people/1/companies/10/remove': () => {
        companies = [];
        return ok();
      },
    });
    open();
    const user = userEvent.setup();
    await click('Remove Ann Doe from Birch Cafe');
    await user.type(dialog().getByLabelText(/Type their email/), 'ann@example.test');
    await user.click(submit('Remove from company'));
    await waitFor(() => expect(screen.getByLabelText('Search by name or email')).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Remove Ann Doe from Birch Cafe' })).toBeNull();
  });

  it('stays on the button that took the opener’s place', async () => {
    let active = true;
    engine(() => [person(1, 'Ann', { active })], {
      'PUT /api/ob/system/people/1/deactivate': () => {
        active = false;
        return ok();
      },
    });
    open();
    const user = userEvent.setup();
    await click('Deactivate the login of Ann Doe');
    await user.type(dialog().getByLabelText(/Type their email/), 'ann@example.test');
    await user.click(submit('Deactivate login'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Activate the login of Ann Doe' })).toHaveFocus(),
    );
  });
});

/** A removal that ends half done: access is gone, so the list no longer shows the company. */
async function removeHalfway() {
  await click('Remove Ann Doe from Birch Cafe');
  await userEvent.setup().type(dialog().getByLabelText(/Type their email/), 'ann@example.test');
  await userEvent.setup().click(submit('Remove from company'));
  await screen.findByText('In no company.');
  await userEvent.setup().click(submit('Cancel'));
}

describe('People: an unfinished removal and access given back', () => {
  const setup = (addAnswer: () => { body: unknown }, listShowsAdd: boolean) => {
    let companies = [link(10, 'Birch Cafe')];
    let fail = false;
    engine([], {
      'GET /api/ob/system/people': () =>
        fail ? err(500, 'X') : { body: { people: [person(7, 'Ann', { companies })] } },
      'PUT /api/ob/system/people/7/companies/10/remove': () => {
        companies = [];
        return err(503, 'REMOVAL_NOT_FINISHED');
      },
      'POST /api/ob/system/people/7/companies': () => {
        if (listShowsAdd) companies = [link(10, 'Birch Cafe')];
        else fail = true;
        return addAnswer();
      },
    });
  };
  const addBack = async () => {
    await click('Add Ann Doe to a company');
    await choose('Company', 'Birch Cafe');
    await choose('Role', 'Staff');
    await userEvent.setup().click(submit('Add to company'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };

  it('forgets the removal once the person is added back, even if the list can’t be read', async () => {
    setup(ok, false);
    open();
    await removeHalfway();
    expect(screen.getByRole('button', { name: 'Finish removing' })).toBeInTheDocument();
    await addBack();
    expect(screen.queryByRole('button', { name: 'Finish removing' })).toBeNull();
  });

  it('forgets the removal when a fresh list shows the membership again', async () => {
    // The add fails here, but the list read after it shows somebody else gave the access back.
    setup(() => err(409, 'ALREADY_MEMBER') as never, true);
    open();
    await removeHalfway();
    await click('Add Ann Doe to a company');
    await choose('Company', 'Birch Cafe');
    await choose('Role', 'Staff');
    await userEvent.setup().click(submit('Add to company'));
    expect(await dialog().findByRole('alert')).toHaveTextContent('already belongs');
    await userEvent.setup().click(submit('Cancel'));
    await screen.findByRole('list', { name: 'Companies of Ann Doe' });
    expect(screen.queryByRole('button', { name: 'Finish removing' })).toBeNull();
  });
});

describe('People: a list that can’t be reloaded', () => {
  it('says it may be out of date, and reads it again on Retry', async () => {
    let fail = false;
    let active = true;
    engine([], {
      'GET /api/ob/system/people': () =>
        fail ? err(500, 'X') : { body: { people: [person(1, 'Ann', { active })] } },
      'PUT /api/ob/system/people/1/deactivate': () => {
        active = false;
        fail = true;
        return ok();
      },
    });
    open();
    const user = userEvent.setup();
    await click('Deactivate the login of Ann Doe');
    await user.type(dialog().getByLabelText(/Type their email/), 'ann@example.test');
    await user.click(submit('Deactivate login'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn’t be reloaded.*out of date/);
    fail = false;
    await click('Retry');
    expect(await screen.findByText('Login deactivated')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Search by name or email')).toHaveFocus();
  });
});

describe('People: somebody or something already gone', () => {
  it('says the person has no login any more when the reload drops them', async () => {
    let people = [person(1, 'Ann'), person(2, 'Bea')];
    engine(() => people, {
      'PUT /api/ob/system/people/1/deactivate': () => {
        people = [person(2, 'Bea')];
        return err(404, 'PERSON_NOT_FOUND');
      },
    });
    open();
    const user = userEvent.setup();
    await click('Deactivate the login of Ann Doe');
    await user.type(dialog().getByLabelText(/Type their email/), 'ann@example.test');
    await user.click(submit('Deactivate login'));
    expect(await screen.findByText(/Ann Doe no longer has a login/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.getByLabelText('Search by name or email')).toHaveFocus());
    // The old action is gone: somebody coming back doesn't reopen the dialog.
    await click('Deactivate the login of Bea Doe');
    expect(screen.queryByText(/no longer has a login/)).toBeNull();
  });

  it('says they were already not a member, and keeps focus', async () => {
    let companies = [link(10, 'Birch Cafe')];
    engine(() => [person(1, 'Ann', { companies })], {
      'PUT /api/ob/system/people/1/companies/10/remove': () => {
        companies = [];
        return err(404, 'NOT_A_MEMBER');
      },
    });
    open();
    const user = userEvent.setup();
    await click('Remove Ann Doe from Birch Cafe');
    await user.type(dialog().getByLabelText(/Type their email/), 'ann@example.test');
    await user.click(submit('Remove from company'));
    expect(await screen.findByText(/Ann Doe was already not a member of Birch Cafe/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Search by name or email')).toHaveFocus());
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
