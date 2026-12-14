import {
  PAYMENT_DETAILS_DOCUMENT_VOIDED,
  PaymentDetailsService,
} from './PaymentDetails.service';

/** A fake knex: reads from `tables`; inserts record the upsert chain. */
const fakeKnex = (tables: Record<string, any[]>) => {
  const upserts: { values: any; conflict: string[]; merge: any }[] = [];
  const knex: any = jest.fn((table: string) => {
    let where: Record<string, unknown> = {};
    const b: any = {
      where: jest.fn((k: any, v?: any) => {
        where =
          typeof k === 'string' ? { ...where, [k]: v } : { ...where, ...k };
        return b;
      }),
      first: jest.fn(async () =>
        (tables[table] || []).find((r) =>
          Object.entries(where).every(([k, v]) => r[k] === v),
        ),
      ),
      insert: jest.fn((values: any) => ({
        onConflict: jest.fn((conflict: string[]) => ({
          merge: jest.fn(async (merge: any) => {
            upserts.push({ values, conflict, merge });
          }),
        })),
      })),
    };
    return b;
  });
  return { knex, upserts };
};

const setup = (tables: Record<string, any[]>) => {
  const { knex, upserts } = fakeKnex({
    ob_refund_receipts: [],
    sales_receipts: [],
    ob_document_voids: [],
    ob_document_payment_details: [],
    ...tables,
  });
  return { service: new PaymentDetailsService(() => knex), upserts };
};

describe('PaymentDetailsService.put (P4b review)', () => {
  it('refuses a voided refund receipt and writes nothing', async () => {
    const t = setup({
      ob_refund_receipts: [{ id: 7, voidedAt: new Date() }],
    });
    await expect(
      t.service.put('refund_receipt', 7, { checkNumber: '1' }),
    ).rejects.toMatchObject({ errorType: PAYMENT_DETAILS_DOCUMENT_VOIDED });
    expect(t.upserts).toEqual([]);
  });

  it('refuses a voided sales receipt and writes nothing', async () => {
    const t = setup({
      sales_receipts: [{ id: 9 }],
      ob_document_voids: [
        { id: 1, document_type: 'SaleReceipt', document_id: 9 },
      ],
    });
    await expect(
      t.service.put('sale_receipt', 9, { paymentMethod: 'cash' }),
    ).rejects.toMatchObject({ errorType: PAYMENT_DETAILS_DOCUMENT_VOIDED });
    expect(t.upserts).toEqual([]);
  });

  it('writes one insert ... on conflict merge (safe under concurrent first PUTs)', async () => {
    const t = setup({ ob_refund_receipts: [{ id: 7, voidedAt: null }] });
    await t.service.put('refund_receipt', 7, {
      paymentMethod: 'check',
      checkNumber: '',
    });
    expect(t.upserts).toHaveLength(1);
    const [u] = t.upserts;
    expect(u.conflict).toEqual(['reference_type', 'reference_id']);
    expect(u.values).toMatchObject({
      reference_type: 'refund_receipt',
      reference_id: 7,
      payment_method: 'check',
      check_number: null,
    });
    expect(u.merge).toMatchObject({
      payment_method: 'check',
      check_number: null,
    });
    expect(u.merge).not.toHaveProperty('reference_type');
  });

  it('merges only the fields sent, so a PUT of the method keeps the check no.', async () => {
    const t = setup({ ob_refund_receipts: [{ id: 7, voidedAt: null }] });
    await t.service.put('refund_receipt', 7, { paymentMethod: 'cash' });
    expect(t.upserts[0].merge).not.toHaveProperty('check_number');
  });
});
