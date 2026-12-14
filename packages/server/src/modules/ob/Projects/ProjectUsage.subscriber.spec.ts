import { ProjectUsageSubscriber } from './ProjectUsage.subscriber';

/** Fake tenant knex: `knex(table).where(...).first('id')` hits when `rows[table]` matches. */
const make = (rows: Record<string, Array<Record<string, unknown>>>) => {
  const knex: any = (table: string) => {
    const filters: Array<Record<string, unknown>> = [];
    const b: any = {
      where: (col: any, val?: unknown) => {
        filters.push(typeof col === 'object' ? col : { [col]: val });
        return b;
      },
      first: async () =>
        (rows[table] || []).find((r) =>
          filters.every((f) => Object.entries(f).every(([k, v]) => r[k] === v)),
        ),
    };
    return b;
  };
  return new ProjectUsageSubscriber((() => knex) as any);
};

const errorOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return { type: e.errorType, status: e.httpStatus };
  }
  return null;
};

describe('M7.2 contacts and items in use by projects or time', () => {
  it('refuses deleting a customer with projects or time entries', async () => {
    const sub = make({ projects: [{ contactId: 7 }] });
    expect(await errorOf(sub.onCustomerDeleting({ customerId: 7 }))).toEqual({
      type: 'CONTACT_IN_USE_BY_PROJECTS',
      status: 400,
    });
    const timeOnly = make({ obTimeActivities: [{ customerId: 8 }] });
    expect(
      (await errorOf(timeOnly.onCustomerDeleting({ customerId: 8 })))?.type,
    ).toBe('CONTACT_IN_USE_BY_PROJECTS');
    expect(await errorOf(sub.onCustomerDeleting({ customerId: 9 }))).toBeNull();
  });

  it('refuses deleting a vendor that worked time entries', async () => {
    const sub = make({
      obTimeActivities: [{ workerType: 'vendor', workerId: 4 }],
    });
    expect((await errorOf(sub.onVendorDeleting({ vendorId: 4 })))?.type).toBe(
      'CONTACT_IN_USE_BY_PROJECTS',
    );
    expect(await errorOf(sub.onVendorDeleting({ vendorId: 5 }))).toBeNull();
  });

  it('refuses deleting an item used by time entries', async () => {
    const sub = make({ obTimeActivities: [{ itemId: 3 }] });
    expect(await errorOf(sub.onItemDeleting({ oldItem: { id: 3 } }))).toEqual({
      type: 'ITEM_IN_USE_BY_TIME',
      status: 400,
    });
    expect(
      await errorOf(sub.onItemDeleting({ oldItem: { id: 2 } })),
    ).toBeNull();
  });

  it('ignores tenants built before the M7.2 tables exist', async () => {
    const knex: any = () => ({
      where() {
        return this;
      },
      first: async () => {
        throw Object.assign(
          new Error("Table 'db.ob_time_activities' doesn't exist"),
          { code: 'ER_NO_SUCH_TABLE' },
        );
      },
    });
    const sub = new ProjectUsageSubscriber((() => knex) as any);
    expect(
      await errorOf(sub.onItemDeleting({ oldItem: { id: 1 } })),
    ).toBeNull();
  });
});
