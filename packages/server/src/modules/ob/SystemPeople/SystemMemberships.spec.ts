import { SystemMembershipsService } from './SystemMemberships.service';
import { refusePeople } from './SystemPeople.errors';

const ADMIN_ROLE = { id: 1, slug: 'admin' };
const STAFF_ROLE = { id: 2, slug: 'staff' };
const ROLES = [ADMIN_ROLE, STAFF_ROLE];
const ACTOR = { userId: 1 } as any;
const EMAIL = 'ann@example.com';
const JOINED = new Date('2026-01-01');

type Row = Record<string, any>;
interface Setup {
  /** The users of the company; person 5 is the one that is changed. */
  users?: Row[];
  membership?: Row;
  person?: Row;
  company?: Row;
  suspended?: boolean;
  credits?: boolean;
  isLastAdmin?: () => boolean;
  /** Fails after the change is made, as a commit does. */
  commitError?: unknown;
  /** The commit is made, but its answer gets lost. */
  committed?: boolean;
  /** Somebody else's change, before the locks are taken a second time. */
  between?: (state: State) => void;
  auditError?: unknown;
}
interface State {
  users: Row[];
  membership?: Row;
}

const memberRow = (fields: Row = {}): Row => ({
  id: 50,
  systemUserId: 5,
  email: EMAIL,
  firstName: 'Ann',
  lastName: 'Old',
  active: true,
  inviteAcceptedAt: JOINED,
  roleId: STAFF_ROLE.id,
  ...fields,
});
const invitedRow = () =>
  memberRow({ systemUserId: null, inviteAcceptedAt: null, firstName: 'Inv' });

/** The service on a company and a system database that are kept in memory. */
const setup = (options: Setup = {}) => {
  const state: State = {
    users: (options.users ?? []).map((user) => ({ ...user })),
    membership: options.membership,
  };
  const calls: string[] = [];
  const person = {
    id: 5,
    email: EMAIL,
    firstName: 'Ann',
    lastName: 'New',
    active: true,
    emailProvenAt: new Date(),
    inviteAcceptedAt: '2026-01-01',
    tenantId: 3,
    ...options.person,
  };
  const company = { id: 7, organizationId: 'org-7', isReady: true };
  Object.assign(company, options.company);

  const matching = (which: Row) =>
    state.users.filter((user) =>
      Object.entries(which).every(([key, value]) => user[key] === value),
    );
  const found = (user?: Row) =>
    user && { ...user, role: ROLES.find(({ id }) => id === user.roleId) };
  const companyUsers = {
    getRole: async (_company: any, id: any) => {
      const role = ROLES.find((it) => it.id === Number(id));
      if (!role) throw refusePeople('ROLE_NOT_FOUND');
      return role;
    },
    findMember: async () =>
      found(
        state.users.find((u) => u.systemUserId === 5 && u.inviteAcceptedAt),
      ),
    findInvited: jest.fn(async (_company: any, emails: string[]) =>
      found(
        state.users.find(
          (u) => !u.inviteAcceptedAt && emails.includes(u.email),
        ),
      ),
    ),
    hasCredits: async () => !!options.credits,
    insert: jest.fn(async (_company: any, values: Row) => {
      state.users.push({ id: 60, ...values });
      return 60;
    }),
    patch: jest.fn(async (_company: any, expected: Row, values: Row) => {
      const rows = matching(expected);
      rows.forEach((row) => Object.assign(row, values));
      return rows.length > 0;
    }),
    delete: jest.fn(async (_company: any, which: Row) => {
      const gone = matching(which);
      state.users = state.users.filter((user) => !gone.includes(user));
    }),
  };
  const userTenants = {
    findOne: async () => state.membership,
    insert: async (row: Row) => {
      state.membership = row;
    },
    where: () => ({
      delete: async () => {
        state.membership = undefined;
      },
    }),
  };
  const login = jest.fn();
  const authEvents = {
    recordInTransaction: jest.fn(async (_entry: Row) => {
      if (options.auditError) throw options.auditError;
    }),
  };
  const accessEnded = { afterCommit: jest.fn() };
  const members = {
    isLastAdmin: jest.fn(async () => options.isLastAdmin?.() ?? false),
  };
  const writes = {
    run: async (_actor: any, _entry: any, change: any) => {
      const before = state.membership;
      try {
        const result = await change('trx');
        if (options.commitError) throw options.commitError;
        return result;
      } catch (error) {
        if (!options.committed) state.membership = before;
        throw error;
      }
    },
  };
  const service = new SystemMembershipsService(
    writes as any,
    { get: async (id: number) => ({ id }) } as any,
    {
      lockCompany: async () => {
        calls.push('company');
        return company;
      },
      lockPerson: async () => {
        calls.push('person');
        return person;
      },
      companyIds: async () => (state.membership ? [7] : []),
    } as any,
    members as any,
    companyUsers as any,
    {
      transaction: async (work: any) => {
        options.between?.(state);
        return work('undo-trx');
      },
      deleteInvites: async () => 0,
    } as any,
    {
      findSuspendedIds: async () => new Set(options.suspended ? [7] : []),
    } as any,
    authEvents as any,
    accessEnded as any,
    { query: () => ({ where: () => ({ patch: login }) }) } as any,
    { query: () => userTenants } as any,
    { query: () => ({ modify: async () => [] }) } as any,
    { query: () => ({ where: () => ({ delete: async () => 0 }) }) } as any,
  );
  (service as any).logger = { error: jest.fn() };

  const codeOf = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error) => error.code ?? error.message,
    );
  return {
    state,
    calls,
    companyUsers,
    login,
    accessEnded,
    members,
    events: () =>
      authEvents.recordInTransaction.mock.calls.map(([{ event }]) => event),
    add: (body: Row = {}) =>
      codeOf(service.add(ACTOR, '5', { companyId: 7, roleId: 2, ...body })),
    changeRole: (roleId: number, personId = '5') =>
      codeOf(
        service.changeRole(ACTOR, personId, '7', {
          roleId: roleId,
        }),
      ),
    remove: (body: Row = {}) =>
      codeOf(service.remove(ACTOR, '5', '7', { confirm: EMAIL, ...body })),
  };
};

const MEMBERSHIP = { userId: 5, tenantId: 7, role: 'member' };
const FAILED = { commitError: new Error('commit failed') };
const joinsMeanwhile = (state: State) => {
  state.membership = MEMBERSHIP;
};

describe('undoing a change whose commit fails', () => {
  it('deletes the user that adding made', async () => {
    const it = setup(FAILED);
    expect(await it.add()).toBe('commit failed');
    expect(it.companyUsers.insert).toHaveBeenCalledTimes(1);
    expect(it.state.users).toEqual([]);
    // Under the locks, taken again in the same order.
    expect(it.calls).toEqual(['company', 'person', 'company', 'person']);
    expect(it.accessEnded.afterCommit).toHaveBeenCalledTimes(1);
  });

  it('keeps that user when the person joined before the undo', async () => {
    const it = setup({ ...FAILED, between: joinsMeanwhile });
    expect(await it.add()).toBe('commit failed');
    expect(it.state.users).toMatchObject([{ systemUserId: 5, active: true }]);
  });

  it('keeps that user when only the answer to the commit got lost', async () => {
    const it = setup({ ...FAILED, committed: true });
    expect(await it.add()).toBe('commit failed');
    expect(it.state.users).toMatchObject([{ systemUserId: 5, active: true }]);
  });

  it('makes the user of an invitation an invited one again', async () => {
    const it = setup({ ...FAILED, users: [invitedRow()] });
    expect(await it.add({ roleId: 1 })).toBe('commit failed');
    expect(it.companyUsers.patch).toHaveBeenCalledTimes(2);
    expect(it.state.users).toEqual([invitedRow()]);
  });

  it('deactivates a member again who was made active', async () => {
    const users = [memberRow({ active: false })];
    const it = setup({ ...FAILED, users, membership: MEMBERSHIP });
    expect(await it.add({ roleId: 1 })).toBe('commit failed');
    expect(it.state.users).toEqual(users);
  });

  it('keeps that member when they are the last Admin by now', async () => {
    const it = setup({
      ...FAILED,
      users: [memberRow({ active: false })],
      membership: MEMBERSHIP,
      isLastAdmin: () => true,
    });
    expect(await it.add({ roleId: 1 })).toBe('commit failed');
    expect(it.state.users).toMatchObject([{ active: true, roleId: 1 }]);
  });

  it('gives the role from before back', async () => {
    const it = setup({
      ...FAILED,
      users: [memberRow()],
      membership: MEMBERSHIP,
    });
    expect(await it.changeRole(1)).toBe('commit failed');
    expect(it.companyUsers.patch).toHaveBeenCalledTimes(2);
    expect(it.state.users).toEqual([memberRow()]);
  });

  it('leaves a role alone that was changed again before the undo', async () => {
    const it = setup({
      ...FAILED,
      users: [memberRow()],
      membership: MEMBERSHIP,
      between: (state) => {
        state.users[0].roleId = 9;
      },
    });
    expect(await it.changeRole(1)).toBe('commit failed');
    expect(it.state.users[0].roleId).toBe(9);
  });

  it('keeps the new Admin when they are the last one by now', async () => {
    const it = setup({
      ...FAILED,
      users: [memberRow()],
      membership: MEMBERSHIP,
      isLastAdmin: () => true,
    });
    expect(await it.changeRole(1)).toBe('commit failed');
    expect(it.state.users[0].roleId).toBe(1);
  });

  it('makes the person active again when removing fails', async () => {
    const it = setup({
      ...FAILED,
      users: [memberRow()],
      membership: MEMBERSHIP,
    });
    expect(await it.remove()).toBe('commit failed');
    expect(it.companyUsers.patch).toHaveBeenCalledTimes(2);
    expect(it.state.users).toEqual([memberRow()]);
    expect(it.companyUsers.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['the removal was saved after all', { committed: true }],
    [
      'they were removed before the undo',
      {
        between: (state: State) => {
          state.membership = undefined;
        },
      },
    ],
  ])('gives no access back when %s', async (_name, options) => {
    const it = setup({
      ...FAILED,
      users: [memberRow()],
      membership: MEMBERSHIP,
      ...options,
    });
    expect(await it.remove()).toBe('commit failed');
    expect(it.state.users).toMatchObject([{ active: false }]);
  });

  it('answers with the first error when the undo fails too', async () => {
    const it = setup({
      ...FAILED,
      between: () => {
        throw new Error('down');
      },
    });
    expect(await it.add()).toBe('commit failed');
    expect(it.accessEnded.afterCommit).toHaveBeenCalledTimes(1);
  });

  it('undoes a change that a deadlock ended, and says to try again', async () => {
    const it = setup({ auditError: { code: 'ER_LOCK_DEADLOCK' } });
    expect(await it.add()).toBe('PERSON_CHANGED');
    expect(it.companyUsers.insert).toHaveBeenCalledTimes(1);
    expect(it.state).toEqual({ users: [], membership: undefined });
  });
});

describe('adding somebody to a company', () => {
  it('uses the user of the invitation, with the name of the login', async () => {
    const it = setup({ users: [invitedRow()] });
    expect(await it.add()).toBeNull();
    expect(it.state.membership).toMatchObject(MEMBERSHIP);
    expect(it.state.users).toMatchObject([
      { id: 50, systemUserId: 5, firstName: 'Ann', lastName: 'New' },
    ]);
    expect(it.state.users[0].inviteAcceptedAt).toBeInstanceOf(Date);
    expect(it.events()).toEqual(['user_added']);
  });

  it('refuses when the company takes the invitation back meanwhile', async () => {
    const it = setup({ users: [invitedRow()] });
    it.companyUsers.patch.mockResolvedValueOnce(false);
    expect(await it.add()).toBe('PERSON_CHANGED');
    expect(it.state.membership).toBeUndefined();
  });

  it('gives a login without a company this one, and an accept date', async () => {
    const it = setup({ person: { tenantId: null, inviteAcceptedAt: null } });
    expect(await it.add()).toBeNull();
    expect(it.login).toHaveBeenCalledWith({
      active: true,
      tenantId: 7,
      inviteAcceptedAt: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
    });
  });

  it('makes a deactivated member active and keeps their name there', async () => {
    const it = setup({
      users: [memberRow({ active: false })],
      membership: MEMBERSHIP,
    });
    expect(await it.add({ roleId: 1 })).toBeNull();
    expect(it.state.users).toEqual([memberRow({ roleId: 1 })]);
    expect(it.events()).toEqual(['user_activated', 'user_role_changed']);
  });

  it('opens a login that its only company had closed', async () => {
    const options = {
      users: [memberRow({ active: false })],
      membership: MEMBERSHIP,
    };
    expect(await setup({ ...options, person: { active: false } }).add()).toBe(
      null,
    );
    const person = { active: false, deactivatedByOperatorAt: new Date() };
    expect(await setup({ ...options, person }).add()).toBe('PERSON_INACTIVE');
  });

  it.each<[string, Setup, Row]>([
    ['COMPANY_SUSPENDED', { suspended: true }, {}],
    ['COMPANY_BEING_DELETED', { company: { isDeleting: true } }, {}],
    ['COMPANY_NOT_READY', { company: { isReady: false } }, {}],
    ['ROLE_NOT_FOUND', {}, { roleId: 99 }],
    ['ALREADY_MEMBER', { users: [memberRow()], membership: MEMBERSHIP }, {}],
    ['PERSON_INACTIVE', { person: { active: false } }, {}],
    ['EMAIL_NOT_CONFIRMED', { person: { emailProvenAt: null } }, {}],
    [
      'EMAIL_NOT_CONFIRMED',
      { person: { emailProvenAt: null } },
      { acceptUnconfirmedEmail: 'true' },
    ],
  ])('refuses with %s and changes nothing', async (code, options, body) => {
    const it = setup(options);
    expect(await it.add(body)).toBe(code);
    expect(it.companyUsers.insert).not.toHaveBeenCalled();
    expect(it.companyUsers.patch).not.toHaveBeenCalled();
    expect(it.accessEnded.afterCommit).not.toHaveBeenCalled();
  });

  it('takes an unconfirmed email that is accepted', async () => {
    const it = setup({ person: { emailProvenAt: null } });
    expect(await it.add({ acceptUnconfirmedEmail: true })).toBeNull();
  });
});

describe('changing a role', () => {
  const member = { users: [memberRow()], membership: MEMBERSHIP };
  const admin = { ...member, users: [memberRow({ roleId: 1 })] };

  it('changes it once, and records from what to what', async () => {
    const it = setup(member);
    expect(await it.changeRole(1)).toBeNull();
    expect(await it.changeRole(1)).toBeNull();
    expect(it.state.users[0].roleId).toBe(1);
    expect(it.events()).toEqual(['user_role_changed']);
  });

  it('refuses when somebody changed it meanwhile', async () => {
    const it = setup(member);
    it.companyUsers.patch.mockResolvedValueOnce(false);
    expect(await it.changeRole(1)).toBe('PERSON_CHANGED');
    expect(it.events()).toEqual([]);
  });

  it.each<[string, Setup, number]>([
    ['NOT_A_MEMBER', {}, 1],
    ['NOT_A_MEMBER', { users: [memberRow()] }, 1],
    [
      'PERSON_INACTIVE',
      { ...member, person: { deactivatedByOperatorAt: new Date() } },
      1,
    ],
    [
      'OWNER_MUST_STAY_ADMIN',
      { ...admin, membership: { ...MEMBERSHIP, role: 'owner' } },
      2,
    ],
    [
      'CANNOT_AUTHORIZED_USER_MUTATE_ROLE',
      { ...member, person: { id: ACTOR.userId } },
      1,
    ],
    ['LAST_ADMIN_REQUIRED', { ...admin, isLastAdmin: () => true }, 2],
    [
      'COMPANY_NOT_READABLE',
      {
        ...admin,
        isLastAdmin: () => {
          throw new Error('down');
        },
      },
      2,
    ],
  ])('refuses with %s and changes nothing', async (code, options, role) => {
    const it = setup(options);
    expect(await it.changeRole(role)).toBe(code);
    expect(it.companyUsers.patch).not.toHaveBeenCalled();
  });
});

describe('removing somebody from a company', () => {
  const member = { users: [memberRow()], membership: MEMBERSHIP };

  it('ends the access before the user is deleted', async () => {
    const it = setup({
      ...member,
      person: { tenantId: 7, defaultTenantId: 7, inviteAcceptedAt: null },
      between: (state) => {
        expect(state.membership).toBeUndefined();
        expect(state.users).toMatchObject([{ active: false }]);
      },
    });
    expect(await it.remove()).toBeNull();
    expect(it.state).toEqual({ users: [], membership: undefined });
    expect(it.login).toHaveBeenCalledWith({
      defaultTenantId: null,
      tenantId: null,
      inviteAcceptedAt: expect.any(String),
    });
    expect(it.events()).toEqual(['user_deleted']);
  });

  it('can be repeated when the user could not be deleted', async () => {
    const it = setup(member);
    it.companyUsers.delete.mockRejectedValueOnce(new Error('down'));
    expect(await it.remove()).toBe('REMOVAL_NOT_FINISHED');
    expect(it.state.membership).toBeUndefined();
    expect(it.state.users).toMatchObject([{ active: false }]);
    expect(it.accessEnded.afterCommit).toHaveBeenCalledTimes(1);

    expect(await it.remove()).toBeNull();
    expect(it.state.users).toEqual([]);
    expect(it.events()).toEqual(['user_deleted']);
    expect(await it.remove()).toBe('NOT_A_MEMBER');
  });

  it('deletes nobody who is back before the last step', async () => {
    const it = setup({ ...member, between: joinsMeanwhile });
    expect(await it.remove()).toBeNull();
    expect(it.state.users).toHaveLength(1);
  });

  it('also removes a login that the system admin deactivated', async () => {
    const person = { active: false, deactivatedByOperatorAt: new Date() };
    const it = setup({ ...member, person });
    expect(await it.remove()).toBeNull();
    expect(it.state.users).toEqual([]);
    // Taking somebody out never opens their login.
    expect(it.login).not.toHaveBeenCalledWith(
      expect.objectContaining({ active: expect.anything() }),
    );
  });

  it.each<[string, Setup, Row]>([
    ['NOT_A_MEMBER', {}, {}],
    ['CANNOT_DELETE_SELF', { ...member, person: { id: ACTOR.userId } }, {}],
    ['CONFIRMATION_MISMATCH', member, { confirm: 'no' }],
    ['CONFIRMATION_MISMATCH', member, { confirm: undefined }],
    [
      'OWNER_CANNOT_BE_REMOVED',
      { ...member, membership: { ...MEMBERSHIP, role: 'owner' } },
      {},
    ],
    ['LAST_ADMIN_REQUIRED', { ...member, isLastAdmin: () => true }, {}],
    ['USER_HAS_ASSOCIATED_TRANSACTIONS', { ...member, credits: true }, {}],
  ])('refuses with %s and changes nothing', async (code, options, body) => {
    const it = setup(options);
    expect(await it.remove(body)).toBe(code);
    expect(it.state.users).toEqual(options.users ?? []);
    expect(it.state.membership).toEqual(options.membership);
    expect(it.companyUsers.patch).not.toHaveBeenCalled();
  });
});
