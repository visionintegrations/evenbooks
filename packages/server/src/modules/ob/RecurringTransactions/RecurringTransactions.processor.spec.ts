import { RecurringTransactionsProcessor } from './RecurringTransactions.processor';
import { OB_RECURRING_TENANT_JOB } from './RecurringTransactions.types';

function setup(ownerId: number | null) {
  const store = new Map<string, unknown>();
  const cls = {
    get: (k: string) => store.get(k),
    set: (k: string, v: unknown) => store.set(k, v),
  };
  const scan = { ownerUserId: jest.fn(async () => ownerId) };
  let actingUser: unknown;
  const generator = {
    generateDue: jest.fn(async () => {
      actingUser = store.get('userId');
      return 0;
    }),
  };
  const processor = new RecurringTransactionsProcessor(
    cls as any,
    scan as any,
    generator as any,
  );
  // @UseCls wraps process(); call the undecorated body through the prototype chain.
  const run = (data: any) =>
    processor.process({ name: OB_RECURRING_TENANT_JOB, data } as any);
  return { run, scan, generator, acting: () => actingUser };
}

describe('B4 recurring processor: acting user', () => {
  it('ignores the userId in the job and runs as the active owner', async () => {
    const { run, scan, generator, acting } = setup(5);
    await run({ organizationId: 'org-1', userId: 999 });
    expect(scan.ownerUserId).toHaveBeenCalledWith('org-1');
    expect(generator.generateDue).toHaveBeenCalledTimes(1);
    expect(acting()).toBe(5);
  });

  it('skips the tenant when it has no active owner', async () => {
    const { run, generator } = setup(null);
    await run({ organizationId: 'org-1', userId: 999 });
    expect(generator.generateDue).not.toHaveBeenCalled();
  });
});
