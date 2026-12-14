import { ProjectTagsSubscriber } from './ProjectTags.subscriber';
import { documentProjectIds } from './projects.utils';

const projects = [
  { id: 1, contactId: 10, status: 'in_progress' },
  { id: 2, contactId: 11, status: 'in_progress' },
  { id: 3, contactId: 10, status: 'canceled' },
];

/**
 * Fake tenant model: `.query(trx).whereIn('id', ids).forShare()` resolves to the
 * matching projects; only a share-locked read returns rows.
 */
const locks: string[] = [];
const make = (oldLineProjects: Array<number | null> = []) => {
  const model = () => ({
    query: () => ({
      whereIn: (_col: string, ids: number[]) => ({
        forShare: async () => {
          locks.push('share');
          return projects.filter((p) => ids.includes(p.id));
        },
      }),
    }),
  });
  const trx: any = () => ({
    where() {
      return this;
    },
    select: async () => oldLineProjects.map((projectId) => ({ projectId })),
  });
  return { sub: new ProjectTagsSubscriber(model as any), trx };
};

const errorType = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('M7.2 project tags on invoices and bills (AR2)', () => {
  it('collects header and line projects', () => {
    expect(
      documentProjectIds({
        projectId: 1,
        entries: [{ projectId: 2 }, { projectId: null }, {}],
        categories: [{ projectId: 3 }],
      }),
    ).toEqual([1, 2, 3]);
  });

  it('refuses a project on an invoice line: v1 tags invoices by header only', async () => {
    const { sub, trx } = make();
    for (const handler of ['onInvoiceCreating', 'onInvoiceEditing'] as const) {
      expect(
        await errorType(
          (sub as any)[handler]({
            saleInvoiceDTO: {
              customerId: 10,
              projectId: 1,
              entries: [{ projectId: 1 }],
            },
            oldSaleInvoice: { projectId: 1 },
            trx,
          }),
        ),
      ).toBe('PROJECT_INVOICE_LINE_PROJECT');
    }
    // A null line project is fine.
    expect(
      await errorType(
        sub.onInvoiceCreating({
          saleInvoiceDTO: {
            customerId: 10,
            projectId: 1,
            entries: [{ projectId: null }, {}],
          },
          trx,
        }),
      ),
    ).toBeNull();
  });

  it('refuses an invoice header project of another customer', async () => {
    const { sub, trx } = make();
    expect(
      await errorType(
        sub.onInvoiceCreating({
          saleInvoiceDTO: { customerId: 10, projectId: 2, entries: [] },
          trx,
        }),
      ),
    ).toBe('PROJECT_CUSTOMER_MISMATCH');
  });

  it('refuses an unknown line project on a bill', async () => {
    const { sub, trx } = make();
    expect(
      await errorType(
        sub.onBillCreating({
          billDTO: { entries: [{ projectId: 99 }] },
          trx,
        }),
      ),
    ).toBe('PROJECT_NOT_FOUND');
  });

  it('refuses a canceled line project unless the document already had it', async () => {
    const fresh = make();
    expect(
      await errorType(
        fresh.sub.onBillEditing({
          billDTO: { entries: [{ projectId: 3 }] },
          oldBill: { id: 5, projectId: null },
          trx: fresh.trx,
        }),
      ),
    ).toBe('PROJECT_NOT_ACTIVE');
    const kept = make([3]);
    expect(
      await errorType(
        kept.sub.onBillEditing({
          billDTO: { entries: [{ projectId: 3 }] },
          oldBill: { id: 5, projectId: null },
          trx: kept.trx,
        }),
      ),
    ).toBeNull();
  });

  it('accepts a bill whose lines use projects of different customers', async () => {
    const { sub, trx } = make();
    expect(
      await errorType(
        sub.onBillCreating({
          billDTO: { projectId: 1, entries: [{ projectId: 2 }] },
          trx,
        }),
      ),
    ).toBeNull();
  });

  it('share-locks the tagged projects so a customer change waits for the document', async () => {
    locks.length = 0;
    const { sub, trx } = make();
    await sub.onBillCreating({ billDTO: { projectId: 1 }, trx });
    expect(locks).toEqual(['share']);
  });
});
