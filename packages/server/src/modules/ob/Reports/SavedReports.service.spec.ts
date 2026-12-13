import { ForbiddenException } from '@nestjs/common';
import { Ability } from '@casl/ability';
import { SavedReportsService } from './SavedReports.service';

const editor = new Ability([
  { action: 'manage-saved-reports', subject: 'Report' },
] as any);
const admin = new Ability([{ action: 'manage', subject: 'all' }] as any);

const setup = (userId: number) => {
  const row = { id: 1, name: 'Mine', reportType: 'journal', createdBy: 7 };
  const query: any = {
    findById: jest.fn().mockResolvedValue(row),
    deleteById: jest.fn().mockResolvedValue(1),
    patchAndFetchById: jest.fn().mockResolvedValue({ ...row, name: 'New' }),
    where: jest.fn().mockReturnThis(),
    whereNot: jest.fn().mockReturnThis(),
    first: jest.fn().mockResolvedValue(undefined),
  };
  const model: any = () => ({ query: () => query });
  const cls: any = {
    get: (k: string) => (k === 'userId' ? userId : undefined),
  };
  return { svc: new SavedReportsService(model, cls), query };
};

describe('C3 saved reports ownership', () => {
  it('the creator can rename and delete', async () => {
    const { svc, query } = setup(7);
    await expect(svc.edit(1, { name: 'New' }, editor)).resolves.toMatchObject({
      name: 'New',
    });
    await expect(svc.delete(1, editor)).resolves.toEqual({ id: 1 });
    expect(query.deleteById).toHaveBeenCalledWith(1);
  });

  it('another user with the ability cannot change it', async () => {
    const { svc, query } = setup(8);
    await expect(svc.edit(1, { name: 'New' }, editor)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(svc.delete(1, editor)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(query.deleteById).not.toHaveBeenCalled();
  });

  it('an admin can change anyone’s saved report', async () => {
    const { svc } = setup(8);
    await expect(svc.delete(1, admin)).resolves.toEqual({ id: 1 });
  });
});
