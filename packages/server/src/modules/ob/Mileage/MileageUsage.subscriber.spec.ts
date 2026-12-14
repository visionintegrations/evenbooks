import { MileageUsageSubscriber } from './MileageUsage.subscriber';

/** Fake tenant knex: `knex(table).where({...}).first('id')` hits when `rows[table]` matches. */
const make = (
  rows: Record<string, Array<Record<string, unknown>>>,
  fail?: unknown,
) => {
  const knex: any = (table: string) => {
    let filter: Record<string, unknown> = {};
    const b: any = {
      where: (f: Record<string, unknown>) => {
        filter = f;
        return b;
      },
      first: async () => {
        if (fail) throw fail;
        return (rows[table] || []).find((r) =>
          Object.entries(filter).every(([k, v]) => r[k] === v),
        );
      },
    };
    return b;
  };
  return new MileageUsageSubscriber((() => knex) as any);
};

const errorOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return { type: e.errorType, status: e.httpStatus };
  }
  return null;
};

describe('M7-3d customers in use by trips', () => {
  it('refuses deleting a customer with trips (400 CUSTOMER_HAS_TRIPS)', async () => {
    const sub = make({ obTrips: [{ customerId: 7 }] });
    expect(await errorOf(sub.onCustomerDeleting({ customerId: 7 }))).toEqual({
      type: 'CUSTOMER_HAS_TRIPS',
      status: 400,
    });
  });

  it('lets a customer without trips be deleted', async () => {
    const sub = make({ obTrips: [{ customerId: 7 }] });
    expect(await errorOf(sub.onCustomerDeleting({ customerId: 8 }))).toBeNull();
  });

  it('ignores a tenant whose ob_trips table is not migrated yet', async () => {
    const sub = make(
      {},
      {
        code: 'ER_NO_SUCH_TABLE',
        message: "Table 'bigcapital_tenant_x.ob_trips' doesn't exist",
      },
    );
    expect(await errorOf(sub.onCustomerDeleting({ customerId: 7 }))).toBeNull();
  });
});
