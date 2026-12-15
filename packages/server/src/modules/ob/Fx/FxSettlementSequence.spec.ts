import { PaymentReceivedAccrualGL } from '@/modules/PaymentReceived/commands/PaymentReceivedAccrualGL';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { normalizeLedgerEntries } from './LedgerBalanceGuard';
import { homeCents, toCents } from './fx-money';
import { attachOtherDocPayments } from './fx-other-payments';
import { FxSiblingPaymentsSubscriber } from './FxSiblingPayments.subscriber';

/**
 * Evenbooks M8-FX R3 over a sequence of postings: credits and write-offs
 * count toward the settled amount, only the last payment is final, and the
 * other payments are re-posted when one is created, edited or deleted.
 * Invoice 1.00 EUR @1.0051 = 1.01 home; each 0.50 at that rate = 0.50 home,
 * so a 0.01 residual must land on the final settlement.
 */
const AR = 10;
const GAIN_LOSS = 900;
const RATE = 1.0051;

type Row = Record<string, any>;

const fakeKnex = (tables: Record<string, Row[]>) => (table: string) => {
  const filters: Array<(r: Row) => boolean> = [];
  let columns: string[] = [];
  const b: any = {
    whereIn: (c: string, v: any[]) => (
      filters.push((r) => v.map(Number).includes(Number(r[c]))), b
    ),
    whereNot: (c: string, v: any) => (
      filters.push((r) => Number(r[c]) !== Number(v)), b
    ),
    select: (...cols: string[]) => ((columns = cols), b),
    then: (resolve: any, reject: any) =>
      Promise.resolve(
        (tables[table] ?? [])
          .filter((r) => filters.every((f) => f(r)))
          .map((r) => {
            const out: Row = {};
            for (const c of columns) {
              const [from, as] = c.split(/\s+as\s+/);
              out[as ?? from] = r[from];
            }
            return out;
          }),
      ).then(resolve, reject),
  };
  return b;
};

const setup = () => {
  const tables: Record<string, Row[]> = {
    sales_invoices: [
      { id: 1, total: 1, exchange_rate: RATE, writtenoff_amount: 0 },
    ],
    payment_receives: [],
    payment_receives_entries: [],
    credit_note_applied_invoice: [],
    credit_notes: [],
  };
  const knex = fakeKnex(tables) as any;
  /** Posted ledgers by key (payment id, or another source). */
  const ledgers = new Map<string, ILedgerEntry[]>();
  ledgers.set('invoice', [
    { accountId: AR, debit: 1.01, credit: 0 } as ILedgerEntry,
  ]);

  const post = async (id: number) => {
    const head = tables.payment_receives.find((p) => p.id === id)!;
    const invoice = tables.sales_invoices[0];
    const payment = {
      id,
      amount: head.amount,
      localAmount: head.amount * head.rate,
      exchangeRate: head.rate,
      paymentDate: head.payment_date,
      currencyCode: 'EUR',
      depositAccountId: 100,
      customerId: 5,
      entries: tables.payment_receives_entries
        .filter((e) => e.payment_receive_id === id)
        .map((e) => ({
          invoiceId: e.invoice_id,
          paymentAmount: e.payment_amount,
          invoice: {
            total: invoice.total,
            exchangeRate: invoice.exchange_rate,
          },
        })),
    } as any;
    await attachOtherDocPayments(knex, 'receive', payment);
    const entries = new PaymentReceivedAccrualGL(payment as PaymentReceived)
      .setARAccountId(AR)
      .setExchangeGainOrLossAccountId(GAIN_LOSS)
      .setBaseCurrencyCode('USD')
      .GLEntries();
    normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
    ledgers.set(`payment:${id}`, entries);
  };

  const subscriber = new FxSiblingPaymentsSubscriber(
    {
      get: () => ({
        rewritePaymentGLEntries: (id: number) => post(id),
      }),
    } as any,
    () => knex,
  );

  const pay = async (id: number, amount: number, date: string, rate = RATE) => {
    tables.payment_receives.push({ id, amount, rate, payment_date: date });
    tables.payment_receives_entries.push({
      payment_receive_id: id,
      invoice_id: 1,
      payment_amount: amount,
    });
    await post(id);
    await subscriber.onPaymentReceivedCreated({
      paymentReceive: { id, entries: [{ invoiceId: 1 }] },
    });
  };

  const edit = async (
    id: number,
    changes: { amount?: number; rate?: number },
  ) => {
    const head = tables.payment_receives.find((p) => p.id === id)!;
    const old = { id, entries: [{ invoiceId: 1 }] };
    Object.assign(head, changes);
    if (changes.amount !== undefined) {
      tables.payment_receives_entries.find(
        (e) => e.payment_receive_id === id,
      )!.payment_amount = changes.amount;
    }
    await post(id);
    await subscriber.onPaymentReceivedEdited({
      paymentReceiveId: id,
      paymentReceive: old,
      oldPaymentReceive: old,
    });
  };

  const remove = async (id: number) => {
    tables.payment_receives = tables.payment_receives.filter(
      (p) => p.id !== id,
    );
    tables.payment_receives_entries = tables.payment_receives_entries.filter(
      (e) => e.payment_receive_id !== id,
    );
    ledgers.delete(`payment:${id}`);
    await subscriber.onPaymentReceivedDeleted({
      paymentReceiveId: id,
      oldPaymentReceive: { id, entries: [{ invoiceId: 1 }] },
    });
  };

  const balance = (accountId: number) =>
    [...ledgers.values()]
      .flat()
      .filter((e) => e.accountId === accountId)
      .reduce((s, e) => s + toCents(e.debit) - toCents(e.credit), 0n);

  return { tables, ledgers, pay, edit, remove, balance };
};

describe('FX settlement over a sequence of postings (R3)', () => {
  it('a credit note applied first counts toward the settlement: A/R(EUR) clears to 0.00 home', async () => {
    const t = setup();
    // Credit note 0.50 EUR @1.0051, applied to the invoice: its own GL took 0.50 home off A/R.
    t.tables.credit_notes.push({ id: 7, exchange_rate: RATE });
    t.tables.credit_note_applied_invoice.push({
      invoice_id: 1,
      credit_note_id: 7,
      amount: 0.5,
    });
    t.ledgers.set('credit-note', [
      { accountId: AR, debit: 0, credit: 0.5 } as ILedgerEntry,
    ]);
    expect(homeCents(0.5, RATE)).toBe(50n);
    await t.pay(1, 0.5, '2026-01-10');
    expect(t.balance(AR)).toBe(0n);
  });

  it('a credit note at another rate: the final payment takes the rest and the gain/loss absorbs it', async () => {
    const t = setup();
    t.tables.credit_notes.push({ id: 7, exchange_rate: 1.2 });
    t.tables.credit_note_applied_invoice.push({
      invoice_id: 1,
      credit_note_id: 7,
      amount: 0.5,
    });
    t.ledgers.set('credit-note', [
      { accountId: AR, debit: 0, credit: 0.6 } as ILedgerEntry,
    ]);
    await t.pay(1, 0.5, '2026-01-10');
    expect(t.balance(AR)).toBe(0n);
  });

  it('a write-off counts toward the settlement', async () => {
    const t = setup();
    t.tables.sales_invoices[0].writtenoff_amount = 0.5;
    t.ledgers.set('write-off', [
      { accountId: AR, debit: 0, credit: 0.5 } as ILedgerEntry,
    ]);
    await t.pay(1, 0.5, '2026-01-10');
    expect(t.balance(AR)).toBe(0n);
  });

  it('editing P1 then P2 keeps A/R(EUR) at 0.00 home (only the last payment is final)', async () => {
    const t = setup();
    await t.pay(1, 0.5, '2026-01-10', 1.1);
    await t.pay(2, 0.5, '2026-01-20', 1.2);
    expect(t.balance(AR)).toBe(0n);
    await t.edit(1, { rate: 1.12 });
    expect(t.balance(AR)).toBe(0n);
    await t.edit(2, { rate: 1.07 });
    expect(t.balance(AR)).toBe(0n);
  });

  it('deleting P1 then paying again keeps A/R(EUR) at 0.00 home', async () => {
    const t = setup();
    await t.pay(1, 0.5, '2026-01-10');
    await t.pay(2, 0.5, '2026-01-20');
    expect(t.balance(AR)).toBe(0n);
    await t.remove(1);
    // Half open: plain relief of 0.50 on 1.01.
    expect(t.balance(AR)).toBe(51n);
    await t.pay(3, 0.5, '2026-01-25');
    expect(t.balance(AR)).toBe(0n);
  });

  it('a back-dated payment that completes the invoice re-posts the later one as final', async () => {
    const t = setup();
    await t.pay(5, 0.5, '2026-01-20');
    await t.pay(6, 0.5, '2026-01-05');
    expect(t.balance(AR)).toBe(0n);
  });
});
