import knex, { Knex } from 'knex';
import { CreditNote } from './CreditNote';
import { CreditNoteAccrualGL } from '../commands/CreditNoteAccrualGL';
import { CommandCreditNoteDTOTransform } from '../commands/CommandCreditNoteDTOTransform.service';
import { EditCreditNoteService } from '../commands/EditCreditNote.service';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';

/**
 * Evenbooks P4a (D9): the remaining credit of a credit memo is what it took off A/R (the
 * total after discount, adjustment and exclusive tax), never the line subtotal.
 */
const AR = 1;

const build = (attrs: Record<string, any> = {}): CreditNote =>
  CreditNote.fromJson({
    id: 7,
    customerId: 3,
    creditNoteDate: '2026-12-01',
    creditNoteNumber: 'CN-7',
    currencyCode: 'USD',
    exchangeRate: 1,
    openedAt: '2026-12-01 00:00:00',
    amount: 100,
    discount: 0,
    discountType: 'amount',
    adjustment: 0,
    refundedAmount: 0,
    invoicesAmount: 0,
    entries: [
      ItemEntry.fromJson({
        index: 1,
        itemId: 10,
        sellAccountId: 400,
        quantity: 1,
        rate: 100,
      }),
    ],
    ...attrs,
  } as any);

const postedAR = (creditNote: CreditNote): number => {
  const entries = new CreditNoteAccrualGL(creditNote)
    .setARAccountId(AR)
    .setDiscountAccountId(2)
    .setAdjustmentAccountId(3)
    .getCreditNoteGLEntries();
  const row = entries.find((e) => e.accountId === AR);
  return Math.round(row.credit * 100) / 100;
};

const validator = () =>
  new CommandCreditNoteDTOTransform(null, null, null, null, null, null);

describe('CreditNote remaining credit (P4a D9)', () => {
  it.each([
    ['amount discount', { discount: 10, discountType: 'amount' }, 90],
    ['percentage discount', { discount: 10, discountType: 'percentage' }, 90],
    ['negative adjustment', { adjustment: -5 }, 95],
    ['positive adjustment', { adjustment: 5 }, 105],
  ])('%s: remaining equals the A/R row posted', (_l, attrs, expected) => {
    const creditNote = build(attrs);

    expect(postedAR(creditNote)).toBe(expected);
    expect(creditNote.creditsRemaining).toBe(expected);
  });

  it('a discounted credit memo already applied up to its A/R amount has nothing left', () => {
    const creditNote = build({ discount: 10, invoicesAmount: 90 });

    expect(creditNote.creditsRemaining).toBe(0);
    expect(creditNote.isClosed).toBe(true);
    // Applying one more cent beyond the posted A/R amount is refused.
    expect(() =>
      validator().validateCreditRemainingAmount(creditNote, 0.01),
    ).toThrow();
  });

  it('refund of total + 0.01 is refused, of exactly the total allowed', () => {
    const creditNote = build({ discount: 10 });

    expect(() =>
      validator().validateCreditRemainingAmount(creditNote, 90.01),
    ).toThrow();
    expect(() =>
      validator().validateCreditRemainingAmount(creditNote, 90),
    ).not.toThrow();
  });

  it('rounds the remaining credit to cents', () => {
    const creditNote = build({
      amount: 100,
      discount: 33.333,
      discountType: 'percentage',
      refundedAmount: 10,
    });
    expect(creditNote.creditsRemaining).toBe(56.67);
  });

  it('remaining is never negative for an over-used credit', () => {
    const creditNote = build({ discount: 10, invoicesAmount: 100 });
    expect(creditNote.creditsRemaining).toBe(0);
  });

  describe('edit check compares the new total', () => {
    const service = (newModel: Record<string, any>, old: CreditNote) => {
      const query = {
        findById: () => query,
        forUpdate: () => query,
        throwIfNotFound: () => Promise.resolve(old),
      };
      const contactQuery = {
        findById: () => contactQuery,
        throwIfNotFound: () => Promise.resolve({ currencyCode: 'USD' }),
      };
      const transform = validator();
      jest
        .spyOn(transform, 'transformCreateEditDTOToModel')
        .mockResolvedValue(newModel as any);
      const entries = {
        validateItemsIdsExistance: jest.fn(),
        validateNonSellableEntriesItems: jest.fn(),
        validateEntriesItemOrAccount: jest.fn(),
        validateEntriesIdsExistance: jest.fn(),
      };
      return new EditCreditNoteService(
        (() => ({ query: () => query })) as any,
        (() => ({ query: () => contactQuery })) as any,
        transform,
        entries as any,
        null,
        null,
      );
    };

    it('refuses a new total below what is already used', async () => {
      const old = build({ invoicesAmount: 90 });
      // Subtotal 100 stays above 90, but the 20 discount makes the total 80.
      const svc = service(
        { amount: 100, discount: 20, discountType: 'amount', adjustment: 0 },
        old,
      );
      await expect(
        svc.validate(7, { customerId: 3, entries: [] } as any, null),
      ).rejects.toThrow();
    });

    it('accepts a new total equal to what is used', async () => {
      const old = build({ invoicesAmount: 90 });
      const svc = service(
        { amount: 100, discount: 10, discountType: 'amount', adjustment: 0 },
        old,
      );
      await expect(
        svc.validate(7, { customerId: 3, entries: [] } as any, null),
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
      CreditNote.query(db)
        .modify(modifier, ...args)
        .toKnexQuery()
        .toSQL().sql;

    it('open compares used against the total, not the subtotal', () => {
      const s = sql('open');
      expect(s).toContain('DISCOUNT_TYPE');
      expect(s).toContain('COALESCE(ADJUSTMENT, 0)');
      expect(s).toContain('TAX_AMOUNT_WITHHELD');
      expect(s).toContain('<');
      expect(s).toContain('`opened_at` is not null');
    });

    it('closed uses >= so an over-used row still lists as closed', () => {
      const s = sql('closed');
      expect(s).toContain('DISCOUNT_TYPE');
      expect(s).toContain('>=');
    });

    it('status sort uses the total', () => {
      const s = sql('sortByStatus', 'asc');
      expect(s).toContain('DISCOUNT_TYPE');
      expect(s).toContain('>=');
    });
  });
});
