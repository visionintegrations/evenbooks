import { EditUserService } from './EditUser.service';

// With real databases: test/ob-system-people.e2e-spec.ts.
describe('EditUserService', () => {
  const ADMIN = 1;
  const STAFF = 2;

  const build = () => {
    const row: Record<string, any> = {
      id: 7,
      systemUserId: 70,
      email: 'person@example.com',
      firstName: 'Old',
      lastName: 'Name',
      roleId: ADMIN,
    };
    const saved: Record<string, any>[] = [];
    // Runs after the user was read and before they are saved.
    const meanwhile = jest.fn();
    const query = () => ({
      findById: () => ({ throwIfNotFound: async () => ({ ...row }) }),
      findOne: () => ({
        whereNot: async () => {
          meanwhile();
        },
      }),
      updateAndFetchById: async (_id: number, values: Record<string, any>) => {
        saved.push(values);
        Object.assign(row, values);
        return { ...row };
      },
    });
    const lock = jest.fn((_login: any, write: any) => write());
    const service = new EditUserService(
      (() => ({ query })) as any,
      { emitAsync: jest.fn() } as any,
      { getSystemUser: async () => ({ id: 99 }) } as any,
      { whileAnotherAdminStays: lock } as any,
    );
    const edit = (roleId: number) =>
      service.editUser(7, {
        firstName: 'New',
        lastName: 'Name',
        email: 'person@example.com',
        roleId,
      });
    return { row, saved, meanwhile, lock, edit };
  };

  it('leaves the role alone when it is the same', async () => {
    const { row, saved, lock, edit } = build();
    await edit(ADMIN);
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toHaveProperty('roleId');
    expect(row).toMatchObject({ firstName: 'New', roleId: ADMIN });
    expect(lock).not.toHaveBeenCalled();
  });

  it('keeps a role that somebody else changed meanwhile', async () => {
    const { row, meanwhile, edit } = build();
    meanwhile.mockImplementation(() => {
      row.roleId = STAFF;
    });
    await edit(ADMIN);
    expect(row).toMatchObject({ firstName: 'New', roleId: STAFF });
  });

  it('saves another role under the lock of the company', async () => {
    const { row, lock, edit } = build();
    await edit(STAFF);
    expect(row.roleId).toBe(STAFF);
    expect(lock).toHaveBeenCalledWith(70, expect.any(Function));
  });
});
