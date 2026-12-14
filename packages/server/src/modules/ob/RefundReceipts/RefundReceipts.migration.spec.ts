import * as migration from '@/database/tenant/migrations/20261228120000_ob_credits_paid_at_sale';

const fakeKnex = (tables: string[]) => {
  const created: Record<string, string[]> = {};
  const tableBuilder = (name: string) => {
    const cols: string[] = (created[name] = []);
    const col: any = {
      unsigned: () => col,
      notNullable: () => col,
      nullable: () => col,
      unique: () => col,
      index: () => col,
    };
    return {
      increments: () => cols.push('id'),
      integer: (c: string) => (cols.push(c), col),
      decimal: (c: string) => (cols.push(c), col),
      date: (c: string) => (cols.push(c), col),
      dateTime: (c: string) => (cols.push(c), col),
      string: (c: string) => (cols.push(c), col),
      timestamps: () => cols.push('timestamps'),
      unique: (c: string[]) => cols.push(`unique(${c.join(',')})`),
    };
  };
  const schema = {
    hasTable: jest.fn((t: string) => Promise.resolve(tables.includes(t))),
    createTable: jest.fn((t: string, fn: (tb: any) => void) => {
      fn(tableBuilder(t));
      return Promise.resolve();
    }),
    dropTableIfExists: jest.fn(() => Promise.resolve()),
  };
  return { knex: { schema } as any, schema, created };
};

describe('P4b migration 20261228120000_ob_credits_paid_at_sale', () => {
  it('creates both tables on a fresh tenant', async () => {
    const { knex, created } = fakeKnex([]);
    await migration.up(knex);
    expect(created.ob_refund_receipts).toEqual(
      expect.arrayContaining([
        'credit_note_id',
        'refund_credit_note_id',
        'customer_id',
        'refund_account_id',
        'amount',
        'voided_at',
        'void_reason',
      ]),
    );
    expect(created.ob_document_payment_details).toEqual(
      expect.arrayContaining([
        'reference_type',
        'reference_id',
        'payment_method',
        'check_number',
        'unique(reference_type,reference_id)',
      ]),
    );
  });

  it('is a no-op when it already ran', async () => {
    const { knex, schema } = fakeKnex([
      'ob_refund_receipts',
      'ob_document_payment_details',
    ]);
    await migration.up(knex);
    expect(schema.createTable).not.toHaveBeenCalled();
  });

  it('down drops the two ob_ tables', async () => {
    const { knex, schema } = fakeKnex([]);
    await migration.down(knex);
    expect(schema.dropTableIfExists).toHaveBeenCalledWith('ob_refund_receipts');
    expect(schema.dropTableIfExists).toHaveBeenCalledWith(
      'ob_document_payment_details',
    );
  });
});
