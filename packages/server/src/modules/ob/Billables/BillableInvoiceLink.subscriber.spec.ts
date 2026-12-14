import { pendingTimeLinks } from '@/modules/ob/Time/Time.context';
import { BillableInvoiceLinkSubscriber } from './BillableInvoiceLink.subscriber';
import { pendingBillableLinks } from './BillableInvoices.service';

/**
 * M7-3b: the under-lock re-check of the one-invoice-project rule (time + charges), and the
 * lock order (time rows before charge rows, like TimeInvoiceLinkSubscriber).
 */
const updatedAt = new Date('2026-12-01T00:00:00Z');

const lockingModel = (name: string, rows: any[], locks: string[]) => () => ({
  query: () => ({
    whereIn: () => ({
      orderBy: () => ({
        forUpdate: async () => {
          locks.push(name);
          return rows;
        },
      }),
    }),
  }),
});

const setup = (timeRows: any[], chargeRows: any[]) => {
  const locks: string[] = [];
  const charges = { charges: lockingModel('charges', chargeRows, locks) };
  const customerModel = () => ({
    query: () => ({ findById: async () => ({ currencyCode: 'USD' }) }),
  });
  const sub = new BillableInvoiceLinkSubscriber(
    charges as any,
    customerModel as any,
    lockingModel('time', timeRows, locks) as any,
  );
  return { sub, locks };
};

const charge = (projectId: number | null) => ({
  id: 7,
  sourceType: 'expense',
  status: 'unbilled',
  customerId: 3,
  currencyCode: 'USD',
  costAmount: 100,
  updatedAt,
  projectId,
});

const dtoPulling = (projectId: number | null) => {
  const dto: any = { customerId: 3, projectId };
  pendingBillableLinks.set(dto, {
    charges: [
      {
        id: 7,
        version: updatedAt.getTime(),
        costMilli: 100000,
        markupPercent: 0,
        markupMilli: 0,
        lineIndex: 2,
        markupLineIndex: null,
      },
    ],
    lineIndexes: [2],
  });
  pendingTimeLinks.set(dto, {
    ids: [11],
    versions: new Map([[11, updatedAt.getTime()]]),
    indexes: [1],
  });
  return dto;
};

describe('BillableInvoiceLinkSubscriber under-lock project check', () => {
  it('locks the time rows before the charge rows', async () => {
    const { sub, locks } = setup([{ id: 11, projectId: 5 }], [charge(5)]);
    await sub.onCreating({ saleInvoiceDTO: dtoPulling(5), trx: {} } as any);
    expect(locks).toEqual(['time', 'charges']);
  });

  it('refuses when a time entry moved to another project after the DTO was built', async () => {
    // buildDto saw time 11 and charge 7 both on project 5 and set the header to 5; under the
    // lock, time 11 now carries project 6.
    const { sub } = setup([{ id: 11, projectId: 6 }], [charge(5)]);
    await expect(
      sub.onCreating({ saleInvoiceDTO: dtoPulling(5), trx: {} } as any),
    ).rejects.toMatchObject({ errorType: 'TIME_PROJECT_MISMATCH' });
  });

  it('refuses when a time entry lost its project, leaving the pulled items mixed', async () => {
    const { sub } = setup([{ id: 11, projectId: null }], [charge(5)]);
    await expect(
      sub.onCreating({ saleInvoiceDTO: dtoPulling(null), trx: {} } as any),
    ).rejects.toMatchObject({ errorType: 'TIME_PROJECTS_MIXED' });
  });

  it('passes when the locked rows still share the invoice project', async () => {
    const { sub } = setup([{ id: 11, projectId: 5 }], [charge(5)]);
    await expect(
      sub.onCreating({ saleInvoiceDTO: dtoPulling(5), trx: {} } as any),
    ).resolves.toBeUndefined();
  });
});
