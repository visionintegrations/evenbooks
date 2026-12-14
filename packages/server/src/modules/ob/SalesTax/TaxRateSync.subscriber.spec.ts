import { TaxRateSyncSubscriber } from './TaxRateSync.subscriber';
import { SalesTaxError } from './SalesTax.utils';

/**
 * A fake model proxy over an in-memory table. Supports the calls the subscriber makes:
 * where(col, val)[.first()|.patch()], findOne(obj), insert(row).
 */
const table = (rows: any[]) => {
  const camel = (k: string) =>
    k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
  const proxy = () =>
    ({
      query: () => {
        let filter = (_r: any) => true;
        const q: any = {
          where: (col: string, val: any) => {
            filter = (r) => r[camel(col)] === val;
            return q;
          },
          first: () => Promise.resolve(rows.find(filter)),
          findOne: (obj: Record<string, any>) =>
            Promise.resolve(
              rows.find((r) =>
                Object.entries(obj).every(([k, v]) => r[camel(k)] === v),
              ),
            ),
          insert: (row: any) => {
            rows.push(row);
            return Promise.resolve(row);
          },
          patch: (p: any) => {
            rows.filter(filter).forEach((r) => Object.assign(r, p));
            return Promise.resolve(1);
          },
          then: (res: any, rej: any) =>
            Promise.resolve(rows.filter(filter)).then(res, rej),
        };
        return q;
      },
    }) as any;
  return proxy;
};

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('C2 TaxRateSyncSubscriber', () => {
  const setup = () => {
    const agencies = [
      { taxRateId: 10, agencyId: 1 },
      { taxRateId: 11, agencyId: 2 },
      { taxRateId: 20, agencyId: 3 },
    ];
    const components = [
      { combinedTaxRateId: 12, componentTaxRateId: 10, rate: 6.25, index: 1 },
      { combinedTaxRateId: 12, componentTaxRateId: 11, rate: 1.5, index: 2 },
    ];
    const s = new TaxRateSyncSubscriber(table(agencies), table(components));
    return { s, agencies, components };
  };

  it('copies the agency mapping when the engine replaces a plain rate', async () => {
    const { s, agencies } = setup();
    await s.onEdited({
      oldTaxRate: { id: 20, rate: 3 },
      taxRate: { id: 21, rate: 4 },
      trx: null,
    } as any);
    expect(agencies).toContainEqual({ taxRateId: 20, agencyId: 3 });
    expect(agencies).toContainEqual({ taxRateId: 21, agencyId: 3 });
  });

  it("rejects changing a component rate's percentage", async () => {
    const { s } = setup();
    expect(
      await codeOf(
        s.onEdited({
          oldTaxRate: { id: 10, rate: 6.25 },
          taxRate: { id: 30, rate: 6.5 },
          trx: null,
        } as any),
      ),
    ).toBe(SalesTaxError.COMPONENT_RATE_IN_COMBINED);
  });

  it("rejects changing a combined rate's percentage via /tax-rates", async () => {
    const { s } = setup();
    expect(
      await codeOf(
        s.onEdited({
          oldTaxRate: { id: 12, rate: 7.75 },
          taxRate: { id: 31, rate: 8 },
          trx: null,
        } as any),
      ),
    ).toBe(SalesTaxError.COMPONENT_RATE_IN_COMBINED);
  });

  it('renaming a component re-points the combined rate and keeps its agency', async () => {
    const { s, agencies, components } = setup();
    await s.onEdited({
      oldTaxRate: { id: 10, rate: 6.25 },
      taxRate: { id: 40, rate: 6.25 },
      trx: null,
    } as any);
    expect(components.map((c) => c.componentTaxRateId)).toEqual([40, 11]);
    expect(agencies).toContainEqual({ taxRateId: 40, agencyId: 1 });
  });

  it('renaming a combined rate copies its components (old id kept for history)', async () => {
    const { s, components } = setup();
    await s.onEdited({
      oldTaxRate: { id: 12, rate: 7.75 },
      taxRate: { id: 50, rate: 7.75 },
      trx: null,
    } as any);
    expect(components.filter((c) => c.combinedTaxRateId === 50).length).toBe(2);
    expect(components.filter((c) => c.combinedTaxRateId === 12).length).toBe(2);
  });

  it('blocks deleting a component rate', async () => {
    const { s } = setup();
    expect(
      await codeOf(s.onDeleting({ oldTaxRate: { id: 11 }, trx: null } as any)),
    ).toBe(SalesTaxError.COMPONENT_RATE_IN_COMBINED);
    expect(
      await codeOf(s.onDeleting({ oldTaxRate: { id: 20 }, trx: null } as any)),
    ).toBe(null);
  });
});
