import { Logger } from '@nestjs/common';
import { ScanRecurringJournals } from '@/modules/EE/RecurringJournals/services/ScanRecurringJournals.service';
import { ScanRecurringInvoices } from '@/modules/RecurringInvoices/services/ScanRecurringInvoices.service';

describe.each([
  ['invoices', ScanRecurringInvoices],
  ['journals', ScanRecurringJournals],
])('the recurring %s scan', (_name, Scan: any) => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('queues each company with its acting user, and skips the others', async () => {
    const tenants = ['broken', 'nobody', 'good'].map((organizationId) => ({
      organizationId,
    }));
    const query: any = Promise.resolve(tenants);
    query.whereNotNull = query.where = () => query;
    const find = jest.fn(async ({ organizationId }: any) => {
      if (organizationId === 'broken') throw new Error('no database');
      return organizationId === 'good' ? { id: 7 } : undefined;
    });
    const enqueueTenant = jest.fn();

    await new Scan(
      { enqueueTenant },
      { query: () => query },
      { find },
      { withoutSuspended: async (rows: unknown) => rows },
    ).scan();

    expect(enqueueTenant.mock.calls).toEqual([
      [{ organizationId: 'good', userId: 7 }],
    ]);
  });
});
