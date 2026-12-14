import { EmployeesService } from './Employees.service';
import { ObEmployeesController } from './Projects.controller';
import { limitEmployeeFields } from './projects.utils';

/**
 * M7.2 security fix: a role with only TimeActivity View can list employees (to pick a
 * worker on a time entry) but sees id, display name and active only. Contact details,
 * notes and the default bill rate need Employee `manage-employees`.
 */
const row = {
  id: 7,
  displayName: 'Sam Worker',
  firstName: 'Sam',
  lastName: 'Worker',
  email: 'sam@example.test',
  phone: '555-0100',
  active: 1,
  defaultBillRate: '95.5000',
  notes: 'Private note',
};

const FULL_KEYS = [
  'active',
  'defaultBillRate',
  'displayName',
  'email',
  'firstName',
  'id',
  'lastName',
  'notes',
  'phone',
];

describe('limitEmployeeFields', () => {
  it('keeps id, display name and active only', () => {
    expect(
      limitEmployeeFields({
        id: 7,
        displayName: 'Sam Worker',
        email: 'x@example.test',
        phone: '1',
        notes: 'n',
        defaultBillRate: 10,
        firstName: 'Sam',
        lastName: 'Worker',
        active: true,
      }),
    ).toEqual({ id: 7, displayName: 'Sam Worker', active: true });
  });
});

describe('EmployeesService field gating', () => {
  const make = () => {
    const query = () => {
      const b: any = {
        onBuild: () => b,
        orderBy: async () => [row],
        findById: async () => row,
      };
      return b;
    };
    return new EmployeesService(
      {} as any,
      (() => ({ query })) as any,
      (() => ({})) as any,
      (() => ({})) as any,
      (() => ({})) as any,
    );
  };

  it('returns the minimal shape from the list without manage-employees', async () => {
    const res = await make().getList({} as any, false);
    expect(res.data).toEqual([
      { id: 7, displayName: 'Sam Worker', active: true },
    ]);
  });

  it('returns the minimal shape for one employee without manage-employees', async () => {
    const res = await make().getOne(7, false);
    expect(res).toEqual({ id: 7, displayName: 'Sam Worker', active: true });
  });

  it('returns the full record with manage-employees', async () => {
    const list = await make().getList({} as any, true);
    expect(Object.keys(list.data[0]).sort()).toEqual(FULL_KEYS);
    expect(list.data[0]).toMatchObject({
      email: 'sam@example.test',
      defaultBillRate: 95.5,
    });
    const one = await make().getOne(7, true);
    expect(Object.keys(one).sort()).toEqual(FULL_KEYS);
  });

  it('defaults to the full record for internal callers (create/edit)', async () => {
    const one = await make().getOne(7);
    expect(Object.keys(one).sort()).toEqual(FULL_KEYS);
  });
});

describe('ObEmployeesController field gating', () => {
  const ability = (...allowed: Array<[string, string]>) => ({
    can: (action: string, subject: string) =>
      allowed.some(([a, s]) => a === action && s === subject),
  });
  const make = () => {
    const calls: Array<[string, unknown, boolean]> = [];
    const svc: any = {
      getList: async (q: unknown, full: boolean) => {
        calls.push(['list', q, full]);
        return { data: [] };
      },
      getOne: async (id: number, full: boolean) => {
        calls.push(['one', id, full]);
        return {};
      },
    };
    return { ctrl: new ObEmployeesController(svc), calls };
  };

  it('asks for the minimal shape when the role has only TimeActivity View', async () => {
    const { ctrl, calls } = make();
    const req: any = { ability: ability(['View', 'TimeActivity']) };
    await ctrl.getList({} as any, req);
    await ctrl.getOne(7, req);
    expect(calls.map((c) => c[2])).toEqual([false, false]);
  });

  it('asks for the full record with Employee manage-employees', async () => {
    const { ctrl, calls } = make();
    const req: any = {
      ability: ability(
        ['View', 'TimeActivity'],
        ['manage-employees', 'Employee'],
      ),
    };
    await ctrl.getList({} as any, req);
    await ctrl.getOne(7, req);
    expect(calls.map((c) => c[2])).toEqual([true, true]);
  });

  it('asks for the full record for admins (manage all)', async () => {
    const { ctrl, calls } = make();
    const req: any = { ability: ability(['manage', 'all']) };
    await ctrl.getOne(7, req);
    expect(calls[0][2]).toBe(true);
  });

  it('asks for the minimal shape when no ability is attached', async () => {
    const { ctrl, calls } = make();
    await ctrl.getOne(7, {} as any);
    expect(calls[0][2]).toBe(false);
  });
});
