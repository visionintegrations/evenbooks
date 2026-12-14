import { ForbiddenException } from '@nestjs/common';
import { Ability } from '@casl/ability';
import { SavedReportsService } from './SavedReports.service';

const editor = new Ability([
  { action: 'manage-saved-reports', subject: 'Report' },
] as any);
const admin = new Ability([{ action: 'manage', subject: 'all' }] as any);

const setup = (userId: number, extra: Record<string, unknown> = {}) => {
  const row: any = {
    id: 1,
    name: 'Mine',
    reportType: 'journal',
    createdBy: 7,
    ...extra,
  };
  const query: any = {
    orderBy: jest.fn().mockResolvedValue([row]),
    insertAndFetch: jest.fn((v: any) => Promise.resolve({ id: 2, ...v })),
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
  const builder: any = {
    validate: jest.fn((spec: any) =>
      Promise.resolve({ ...spec, normalised: true }),
    ),
  };
  const groups: any = () => ({
    query: () => ({ findById: jest.fn().mockResolvedValue(undefined) }),
  });
  return {
    svc: new SavedReportsService(model, cls, builder, groups),
    query,
    builder,
  };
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

describe('M7.4d saved report visibility and builder specs', () => {
  const viewer = new Ability([
    { action: 'read-profit-loss', subject: 'Report' },
  ] as any);

  it('a private report is listed and readable only by its creator and admins', async () => {
    const mine = setup(7, { shared: 0 });
    await expect(mine.svc.list(viewer)).resolves.toHaveLength(1);
    await expect(mine.svc.get(1, viewer)).resolves.toMatchObject({
      shared: false,
    });

    const other = setup(8, { shared: 0 });
    await expect(other.svc.list(viewer)).resolves.toHaveLength(0);
    await expect(other.svc.get(1, viewer)).rejects.toMatchObject({
      errorType: 'SAVED_REPORT_NOT_FOUND',
    });

    const boss = setup(8, { shared: 0 });
    await expect(boss.svc.list(admin)).resolves.toHaveLength(1);
  });

  it('shared reports (and C3 rows) stay visible org-wide', async () => {
    const { svc } = setup(8, { shared: 1 });
    await expect(svc.list(viewer)).resolves.toHaveLength(1);
    const legacy = setup(8);
    await expect(legacy.svc.get(1, viewer)).resolves.toMatchObject({
      shared: true,
    });
  });

  it('a custom report validates its spec and records the spec version', async () => {
    const { svc, builder, query } = setup(7);
    const row = await svc.create({
      name: 'By crew',
      reportType: 'custom',
      options: { spec: { source: 'transactions', columns: ['date'] } },
      shared: false,
    });
    expect(builder.validate).toHaveBeenCalled();
    expect(query.insertAndFetch).toHaveBeenCalledWith(
      expect.objectContaining({ shared: false, specVersion: 1 }),
    );
    expect((row as any).options.spec.normalised).toBe(true);
  });

  it('a custom report without a spec is refused; an unknown group is refused', async () => {
    const { svc } = setup(7);
    await expect(
      svc.create({ name: 'X', reportType: 'custom', options: {} }),
    ).rejects.toMatchObject({ errorType: 'SAVED_REPORT_OPTIONS_INVALID' });
    await expect(
      svc.create({ name: 'Y', reportType: 'journal', groupId: 99 }),
    ).rejects.toMatchObject({ errorType: 'REPORT_GROUP_NOT_FOUND' });
  });

  it('a name clash gives the same generic error whether or not the other report is visible', async () => {
    const hidden = setup(8);
    hidden.query.first.mockResolvedValue({ id: 5, shared: 0, createdBy: 7 });
    const visible = setup(8);
    visible.query.first.mockResolvedValue({ id: 6, shared: 1, createdBy: 7 });
    const errOf = (s: ReturnType<typeof setup>) =>
      s.svc.create({ name: 'Taken', reportType: 'journal' }).catch((e) => e);
    const [a, b] = await Promise.all([errOf(hidden), errOf(visible)]);
    expect(a).toMatchObject({ errorType: 'SAVED_REPORT_NAME_TAKEN' });
    expect({ type: a.errorType, message: a.message }).toEqual({
      type: b.errorType,
      message: b.message,
    });
    expect(a.message).not.toMatch(/private|another user|exists/i);
  });
});
