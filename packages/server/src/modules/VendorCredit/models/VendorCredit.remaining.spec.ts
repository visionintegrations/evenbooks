import knex, { Knex } from 'knex';
import { VendorCredit } from './VendorCredit';
import { VendorCreditAccrualGL } from '../commands/VendorCreditAccrualGL';
import { VendorCreditDTOTransformService } from '../commands/VendorCreditDTOTransform.service';
import { EditVendorCreditService } from '../commands/EditVendorCredit.service';
import { RefundVendorCreditService } from '@/modules/VendorCreditsRefund/commands/RefundVendorCredit.service';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';

/**
 * Evenbooks P4a (D9): the remaining credit of a vendor credit is what it took off A/P (the
 * total after discount and adjustment), never the line subtotal.
 */
const AP = 1;

const build = (attrs: Record<string, any> = {}): VendorCredit =>
  VendorCredit.fromJson({
    id: 9,
    vendorId: 4,
    vendorCreditDate: '2026-12-01',
    vendorCreditNumber: 'VC-9',
    currencyCode: 'USD',
    exchangeRate: 1,
    openedAt: '2026-12-01 00:00:00',
    amount: 100,
    discount: 0,
    discountType: 'amount',
    adjustment: 0,
    refundedAmount: 0,
    invoicedAmount: 0,
    entries: [
      ItemEntry.fromJson({
        index: 1,
        costAccountId: 600,
        description: 'Supplies',
        quantity: 1,
        rate: 100,
      }),
    ],
    ...attrs,
  } as any);

const postedAP = (vendorCredit: VendorCredit): number => {
  const gl = new VendorCreditAccrualGL(vendorCredit);
  gl.setAPAccountId(AP);
  gl.setPurchaseDiscountAccountId(2);
  gl.setOtherExpensesAccountId(3);
  const row = gl.getVendorCreditGLEntries().find((e) => e.accountId === AP);
  return Math.round(row.debit * 100) / 100;
};

const transform = () =>
  new VendorCreditDTOTransformService(null, null, null, null);

describe('VendorCredit remaining credit (P4a D9)', () => {
  it.each([
    ['amount discount', { discount: 10, discountType: 'amount' }, 90],
    ['percentage discount', { discount: 10, discountType: 'percentage' }, 90],
    ['negative adjustment', { adjustment: -5 }, 95],
    ['positive adjustment', { adjustment: 5 }, 105],
  ])('%s: remaining equals the A/P row posted', (_l, attrs, expected) => {
    const vendorCredit = build(attrs);

    expect(postedAP(vendorCredit)).toBe(expected);
    expect(vendorCredit.creditsRemaining).toBe(expected);
  });

  it('a discounted vendor credit already applied up to its A/P amount has nothing left', () => {
    const vendorCredit = build({ discount: 10, invoicedAmount: 90 });

    expect(vendorCredit.creditsRemaining).toBe(0);
    expect(vendorCredit.isClosed).toBe(true);
    // Applying one more cent to a bill beyond the posted A/P amount is refused.
    expect(() =>
      transform().validateCreditRemainingAmount(vendorCredit, 0.01),
    ).toThrow();
  });

  it('refund of total + 0.01 is refused, of exactly the total allowed', () => {
    const vendorCredit = build({ discount: 10 });
    const refund = new RefundVendorCreditService(null, null, null);

    expect(() =>
      refund.validateVendorCreditRemainingCredit(vendorCredit, 90.01),
    ).toThrow();
    expect(() =>
      refund.validateVendorCreditRemainingCredit(vendorCredit, 90),
    ).not.toThrow();
  });

  it('remaining is never negative for an over-used credit', () => {
    expect(build({ discount: 10, refundedAmount: 100 }).creditsRemaining).toBe(
      0,
    );
  });

  describe('edit check compares the new total', () => {
    const service = (newModel: Record<string, any>, old: VendorCredit) => {
      const query = {
        findById: () => query,
        forUpdate: () => query,
        throwIfNotFound: () => Promise.resolve(old),
      };
      const contactQuery = {
        modify: () => contactQuery,
        findById: () => contactQuery,
        throwIfNotFound: () => Promise.resolve({ currencyCode: 'USD' }),
      };
      const t = transform();
      jest
        .spyOn(t, 'transformCreateEditDTOToModel')
        .mockResolvedValue(newModel as any);
      const entries = {
        validateItemsIdsExistance: jest.fn(),
        validateNonPurchasableEntriesItems: jest.fn(),
        validateEntriesItemOrAccount: jest.fn(),
        validateEntriesIdsExistance: jest.fn(),
      };
      return new EditVendorCreditService(
        null,
        null,
        entries as any,
        t,
        (() => ({ query: () => query })) as any,
        (() => ({ query: () => contactQuery })) as any,
      );
    };

    it('refuses a new total below what is already used', async () => {
      const old = build({ invoicedAmount: 90 });
      const svc = service(
        { amount: 100, discount: 20, discountType: 'amount', adjustment: 0 },
        old,
      );
      await expect(
        svc.validate(9, { vendorId: 4, entries: [] } as any, null),
      ).rejects.toThrow();
    });

    it('accepts a new total equal to what is used', async () => {
      const old = build({ invoicedAmount: 90 });
      const svc = service(
        { amount: 100, discount: 10, discountType: 'amount', adjustment: 0 },
        old,
      );
      await expect(
        svc.validate(9, { vendorId: 4, entries: [] } as any, null),
      ).resolves.toBeDefined();
    });
  });

  describe('open / closed / status sort SQL', () => {
    let db: Knex;
    beforeAll(() => {
      db = knex({ client: 'mysql2' });
    });
    afterAll(async () => {
      await db.destroy();
    });
    const sql = (modifier: string, ...args: any[]) =>
      VendorCredit.query(db)
        .modify(modifier, ...args)
        .toKnexQuery()
        .toSQL().sql;

    it('open compares used against the total, not the subtotal', () => {
      const s = sql('open');
      expect(s).toContain('DISCOUNT_TYPE');
      expect(s).toContain('COALESCE(ADJUSTMENT, 0)');
      expect(s).not.toContain('TAX_AMOUNT_WITHHELD');
      expect(s).toContain('`opened_at` is not null');
    });

    it('closed uses >= so an over-used row still lists as closed', () => {
      const s = sql('closed');
      expect(s).toContain('DISCOUNT_TYPE');
      expect(s).toContain('>=');
    });

    it('status sort uses the total', () => {
      expect(sql('sortByStatus', 'asc')).toContain('DISCOUNT_TYPE');
    });
  });
});
