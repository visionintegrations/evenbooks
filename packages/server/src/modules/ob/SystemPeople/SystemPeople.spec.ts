import { HttpStatus } from '@nestjs/common';
import { ClsServiceManager } from 'nestjs-cls';
import { UsableCompanyService } from '../MemberAccess/UsableCompany.service';
import { SystemAdminWriteService } from '../SystemAdmin/SystemAdminWrite.service';
import { AccessEndedService } from './AccessEnded.service';
import {
  activeAdminIds,
  CompanyMember,
  CompanyMembersService,
} from './CompanyMembers.service';
import { parseId, refusePeople } from './SystemPeople.errors';
import { SystemPeopleService } from './SystemPeople.service';
import { SystemPeopleWritesService } from './SystemPeopleWrites.service';

/** A model whose every query builder call chains and resolves to `rows`. */
const model = (rows: unknown, seen: unknown[][] = []) => {
  const builder: any = new Proxy(
    {},
    {
      get: (_target, name) => {
        if (name === 'then') {
          return (ok: any, fail: any) => Promise.resolve(rows).then(ok, fail);
        }
        return (...args: unknown[]) => {
          seen.push([name, ...args]);
          return builder;
        };
      },
    },
  );
  return { query: () => builder } as any;
};
const ADMIN = { id: 1, name: 'Admin', isAdmin: true };
const STAFF = { id: 2, name: 'Staff', isAdmin: false };
const person = (
  userId: number,
  fields: Partial<CompanyMember> = {},
): CompanyMember => ({
  userId,
  active: true,
  inviteAccepted: true,
  role: ADMIN,
  ...fields,
});
const company = (id: number, fields = {}) =>
  ({
    id,
    organizationId: `org-${id}`,
    isReady: true,
    isActive: true,
    metadata: { name: `Company ${id}` },
    ...fields,
  }) as any;

describe('parseId', () => {
  it.each([
    ['12', 12],
    [12, 12],
    ['0', null],
    ['1e3', null],
    ['5abc', null],
    [[7], null],
    [null, null],
    [undefined, null],
  ])('reads %p as %p', (value, id) => {
    expect(parseId(value)).toBe(id);
  });
});

describe('the last Admin of a company', () => {
  const service = (members: CompanyMember[], otherLogin?: object) => {
    const found = new CompanyMembersService(
      ClsServiceManager.getClsService(),
      {} as any,
      {} as any,
      {} as any,
      model(otherLogin),
      model([]),
    );
    jest.spyOn(found, 'readMembers').mockResolvedValue(members);
    return found;
  };

  it('counts active, accepted users with the Admin role once', () => {
    expect(
      activeAdminIds([
        person(1),
        person(1),
        person(2, { active: false }),
        person(3, { inviteAccepted: false }),
        person(4, { role: STAFF }),
        person(5, { role: null }),
      ]),
    ).toEqual([1]);
  });

  it('is the only one there is', async () => {
    const members = [person(1), person(2, { role: STAFF })];
    expect(await service(members).isLastAdmin(1, company(1), null!)).toBe(true);
  });

  it('is also the only one who can still sign in', async () => {
    const members = [person(1), person(2)];
    const isLast = (login?: object) =>
      service(members, login).isLastAdmin(1, company(1), null!);
    expect(await isLast(undefined)).toBe(true);
    expect(await isLast({ id: 2 })).toBe(false);
  });

  it('is nobody who is no active Admin', async () => {
    const members = [person(1, { active: false }), person(2, { role: STAFF })];
    const found = service(members);
    expect(await found.isLastAdmin(1, company(1), null!)).toBe(false);
    expect(await found.isLastAdmin(2, company(1), null!)).toBe(false);
  });
});

describe('listing people', () => {
  const user = {
    id: 5,
    firstName: 'Ann',
    lastName: null,
    email: 'ann@example.com',
    active: 1,
    emailProvenAt: new Date(),
    defaultTenantId: 9,
    password: 'hash',
    verifyToken: 'token',
  };

  it('keeps a person whose company cannot be read, and leaks nothing', async () => {
    const links = [
      { userId: 5, tenantId: 1, role: 'owner', tenant: company(1) },
      { userId: 5, tenantId: 2, role: 'member', tenant: company(2) },
      {
        userId: 5,
        tenantId: 3,
        role: 'member',
        tenant: company(3, { isReady: false }),
      },
    ];
    const members = {
      tryReadMembers: jest.fn(async ({ id }) =>
        id === 1 ? [person(5, { active: false })] : null,
      ),
    };
    const [found] = await new SystemPeopleService(
      model([user]),
      model(links),
      model([]),
      { findSuspendedIds: async () => new Set([2]) } as any,
      members as any,
    ).list();

    expect(found).toEqual({
      id: 5,
      firstName: 'Ann',
      lastName: null,
      email: 'ann@example.com',
      emailConfirmed: true,
      active: true,
      // Company 9 is not one of theirs any more.
      defaultCompanyId: null,
      companies: [
        {
          id: 1,
          name: 'Company 1',
          state: 'active',
          isOwner: true,
          role: { id: 1, name: 'Admin' },
          memberState: 'inactive',
        },
        {
          id: 2,
          name: 'Company 2',
          state: 'suspended',
          isOwner: false,
          role: null,
          memberState: 'unknown',
        },
        {
          id: 3,
          name: 'Company 3',
          state: 'not_set_up',
          isOwner: false,
          role: null,
          memberState: 'unknown',
        },
      ],
    });
    // The one that is not set up has no database to open.
    expect(members.tryReadMembers).toHaveBeenCalledTimes(2);
  });
});

describe('deactivating a login', () => {
  const deactivate = async (
    fields: { isLastAdmin?: () => Promise<boolean>; actorId?: number } = {},
  ) => {
    const patched: unknown[][] = [];
    const accessEnded = { afterCommit: jest.fn() };
    const service = new SystemPeopleWritesService(
      { run: (_actor: any, _entry: any, change: any) => change(null) } as any,
      { get: async (id: number) => ({ id }) } as any,
      {
        lockPersonWithCompanies: async () => ({
          person: { id: 5, email: 'ann@example.com', active: true },
          companies: [company(1), company(2, { isReady: false })],
        }),
      } as any,
      { isLastAdmin: fields.isLastAdmin ?? (async () => false) } as any,
      {} as any,
      accessEnded as any,
      model(1, patched),
      model(1),
    );
    const result = service.deactivate(
      { userId: fields.actorId ?? 1 } as any,
      '5',
      { confirm: 'ann@example.com' },
    );
    const code = await result.then(
      () => null,
      (error) => error.code,
    );
    return { code, patched, accessEnded };
  };

  it.each([
    ['yourself', { actorId: 5 }, 'CANNOT_DEACTIVATE_SELF'],
    [
      'the last Admin of a company',
      { isLastAdmin: async () => true },
      'LAST_ADMIN_REQUIRED',
    ],
    [
      'somebody in a company that cannot be read',
      { isLastAdmin: () => Promise.reject(new Error('down')) },
      'COMPANY_NOT_READABLE',
    ],
  ])('refuses %s and changes nothing', async (_name, fields, code) => {
    const result = await deactivate(fields);
    expect(result.code).toBe(code);
    expect(result.patched).toEqual([]);
    expect(result.accessEnded.afterCommit).not.toHaveBeenCalled();
  });
});

describe('after a change to the access is committed', () => {
  it('does not fail when the dashboards cannot be dropped', () => {
    const emit = jest.fn(() => {
      throw new Error('no socket server');
    });
    const service = new AccessEndedService({ emit } as any);
    expect(() => service.afterCommit(5, [company(1)])).not.toThrow();
    expect(emit).toHaveBeenCalledWith('ob.login.access_changed', { userId: 5 });
  });
});

describe('a company somebody can use', () => {
  const isUsable = (
    fields: object = {},
    {
      membership = { id: 1 } as object | undefined,
      suspended = [] as number[],
      isActiveMember = async () => true,
    } = {},
  ) =>
    new UsableCompanyService(
      model(membership),
      { findSuspendedIds: async () => new Set(suspended) } as any,
      { isActiveMember } as any,
    ).isUsable(5, company(1, fields));

  it('is one that is open to them', async () => {
    expect(await isUsable()).toBe(true);
  });

  it.each([
    ['closed or being deleted', () => isUsable({ isActive: false })],
    ['not set up', () => isUsable({ isReady: false })],
    ['suspended', () => isUsable({}, { suspended: [1] })],
    [
      'one that deactivated them',
      () => isUsable({}, { isActiveMember: async () => false }),
    ],
    [
      'not readable',
      () =>
        isUsable(
          {},
          { isActiveMember: () => Promise.reject(new Error('down')) },
        ),
    ],
  ])('is not one that is %s', async (_name, check) => {
    expect(await check()).toBe(false);
  });

  it('is not one they are no member of', async () => {
    const service = new UsableCompanyService(
      model(undefined),
      { findSuspendedIds: async () => new Set() } as any,
      { isActiveMember: async () => true } as any,
    );
    expect(await service.isUsable(5, company(1))).toBe(false);
  });
});

describe('options of a system admin change', () => {
  const run = async (reason: unknown, options?: object, failures = 0) => {
    const audit = { recordWrite: jest.fn(), recordRefusedWrite: jest.fn() };
    const transaction = jest.fn(async (work: any, _config?: any) => {
      if (failures-- > 0) throw { code: 'ER_LOCK_DEADLOCK' };
      return work('trx');
    });
    const service = new SystemAdminWriteService(
      { transaction } as any,
      audit as any,
    );
    const result = await service
      .run(
        {} as any,
        { action: 'a', target: '1', reason },
        async () => 'done',
        options,
      )
      .catch((error) => error.code);
    return { result, transaction, audit };
  };

  it('takes no reason only where it is optional, and keeps the limit', async () => {
    const optional = { reasonOptional: true };
    expect((await run(undefined)).result).toBe('REASON_REQUIRED');
    expect((await run(undefined, optional)).result).toBe('done');
    expect((await run('x'.repeat(256), optional)).result).toBe(
      'REASON_TOO_LONG',
    );
  });

  it('repeats a change that was ended by a deadlock, recording it once', async () => {
    const { result, transaction, audit } = await run(
      undefined,
      { reasonOptional: true, readCommitted: true, retryDeadlocks: true },
      1,
    );
    expect(result).toBe('done');
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(transaction.mock.calls[0][1]).toEqual({
      isolationLevel: 'read committed',
    });
    expect(audit.recordWrite).toHaveBeenCalledTimes(1);
    expect(audit.recordRefusedWrite).not.toHaveBeenCalled();
  });

  it('names the company in a refusal', () => {
    const refusal = refusePeople('LAST_ADMIN_REQUIRED', 'company 3');
    expect(refusal.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(JSON.stringify(refusal.getResponse())).toContain('company 3');
  });
});
