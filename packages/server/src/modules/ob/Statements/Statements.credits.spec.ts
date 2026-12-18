import { StatementsService } from './Statements.service';
import { CreditNote } from '@/modules/CreditNotes/models/CreditNote';

/**
 * Evenbooks P4a (D9): a statement shows a credit memo's posted total as the original amount
 * and its remaining credit on that total (after discount, adjustment and exclusive tax).
 */
describe('StatementsService open credits (P4a)', () => {
  const chain = (rows: any[]) => {
    const q: any = {
      where: () => q,
      whereNotNull: () => q,
      withGraphFetched: () => Promise.resolve(rows),
      then: (res: any, rej: any) => Promise.resolve(rows).then(res, rej),
    };
    return q;
  };
  const laterUses = (rows: any[]) => {
    const q: any = {
      then: (ok: any, no: any) => Promise.resolve(rows.splice(0)).then(ok, no),
    };
    ['join', 'whereIn', 'where', 'select'].forEach((m) => (q[m] = () => q));
    return q;
  };
  const service = (notes: CreditNote[], uses: any[] = []) =>
    new StatementsService(
      null,
      null,
      null,
      null,
      null,
      null,
      (() => ({ query: () => chain([]) })) as any,
      (() => ({ query: () => chain(notes) })) as any,
      null,
      (() => () => laterUses(uses)) as any,
    );

  const note = (attrs: Record<string, any>) =>
    CreditNote.fromJson({
      id: 1,
      customerId: 5,
      creditNoteNumber: 'CN-1',
      creditNoteDate: '2026-12-01',
      currencyCode: 'USD',
      exchangeRate: 1,
      openedAt: '2026-12-01 00:00:00',
      amount: 100,
      discount: 10,
      discountType: 'amount',
      adjustment: 0,
      isInclusiveTax: false,
      taxAmountWithheld: 7.2,
      refundedAmount: 0,
      invoicesAmount: 0,
      ...attrs,
    } as any);

  it('a taxed, discounted credit memo shows its total and the remaining on it', async () => {
    const credits = await (
      service([note({ invoicesAmount: 30 })]) as any
    ).openCredits(5, '2026-12-31');

    expect(credits).toHaveLength(1);
    // 100 - 10 discount + 7.20 tax = 97.20 credited to A/R.
    expect(credits[0].originalLocal).toBe(97.2);
    expect(credits[0].openLocal).toBe(67.2);
  });

  it('credit used after the statement date was still open on it', async () => {
    const credits = await (
      service(
        [note({ invoicesAmount: 97.2 })],
        [{ docId: 1, amount: '50.000' }],
      ) as any
    ).openCredits(5, '2026-12-31');
    expect(credits[0].openLocal).toBe(50);
  });

  it('a credit memo used up to its total is not open', async () => {
    const credits = await (
      service([note({ invoicesAmount: 97.2 })]) as any
    ).openCredits(5, '2026-12-31');
    expect(credits).toHaveLength(0);
  });

  it('applies the exchange rate to both amounts', async () => {
    const credits = await (
      service([note({ exchangeRate: 2, refundedAmount: 7.2 })]) as any
    ).openCredits(5, '2026-12-31');
    expect(credits[0].originalLocal).toBe(194.4);
    expect(credits[0].openLocal).toBe(180);
  });
});
