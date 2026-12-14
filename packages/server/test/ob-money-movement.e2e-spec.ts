import {
  api,
  cancelLock,
  createVendor,
  errorType,
  today,
  trialBalance,
  uniq,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks M8 P2: money movement. Credit card credits (ob/credit-card-credits) and the guarded
 * Transfer / Pay down credit card path (ob/transfers). See docs/evenbooks/design/m8-p2-money-movement.md.
 */
const idOf = (body: any) => body?.id ?? body?.data?.id;
const cents = (v: unknown) =>
  Math.round(
    Number((v as any)?.amount ?? (v as any)?.data?.amount ?? v ?? 0) * 100,
  );

const account = async (name: string, accountType: string) => {
  const res = await api().post('/accounts', {
    name: `${name} ${uniq()}`,
    accountType,
  });
  expect([200, 201]).toContain(res.status);
  return idOf(res.body) as number;
};

/** Account balance in cents (the engine's `amount`, in the account's normal direction). */
const balance = async (id: number) => {
  const res = await api().get(`/accounts/${id}`);
  expect(res.status).toBe(200);
  return cents(res.body?.data?.amount ?? res.body?.amount);
};

/** GL rows of one document: [account_id, debit cents, credit cents, contact_id]. */
const legs = async (referenceType: string, referenceId: number) => {
  const res = await api().get(
    `/reports/transactions-by-reference?referenceType=${referenceType}&referenceId=${referenceId}`,
  );
  expect(res.status).toBe(200);
  return (res.body.transactions || []).map((r: any) => [
    Number(r.account_id),
    cents(r.debit),
    cents(r.credit),
    r.contact_id ?? null,
  ]);
};

const sum = (rows: any[], i: number) => rows.reduce((a, r) => a + r[i], 0);

let checkingId: number;
let savingsId: number;
let cardId: number;
let suppliesId: number;
let travelId: number;
let vendorId: number;

describe('Evenbooks M8 P2 money movement (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
    checkingId = await account('P2 Checking', 'bank');
    savingsId = await account('P2 Savings', 'bank');
    cardId = await account('P2 Card', 'credit-card');
    suppliesId = await account('P2 Supplies', 'expense');
    travelId = await account('P2 Travel', 'expense');
    vendorId = await createVendor('P2 Outfitters');
  });

  describe('credit card credit', () => {
    it('posts Dr card / Cr each line on the payee, balanced', async () => {
      const tb0 = await trialBalance();
      const [card0, sup0, trv0] = await Promise.all([
        balance(cardId),
        balance(suppliesId),
        balance(travelId),
      ]);
      const res = await api().post('/ob/credit-card-credits', {
        cardAccountId: cardId,
        payeeId: vendorId,
        creditDate: today,
        referenceNo: `CC-${uniq()}`.slice(0, 40),
        memo: 'Returned tent',
        lines: [
          { accountId: suppliesId, amount: 50, description: 'Tent' },
          { accountId: travelId, amount: 30 },
        ],
      });
      expect(res.status).toBe(201);
      expect(Number(res.body.total)).toBe(80);
      expect(res.body.status).toBe('posted');
      expect(res.body.lines.map((l: any) => Number(l.amount))).toEqual([
        50, 30,
      ]);
      const id = res.body.id;

      const rows = await legs('CreditCardCredit', id);
      expect(rows).toHaveLength(3);
      expect(sum(rows, 1)).toBe(sum(rows, 2));
      expect(rows).toEqual(
        expect.arrayContaining([
          [cardId, 8000, 0, vendorId],
          [suppliesId, 0, 5000, vendorId],
          [travelId, 0, 3000, vendorId],
        ]),
      );
      // Card liability falls by 80; each expense falls by its line.
      expect(await balance(cardId)).toBe(card0 - 8000);
      expect(await balance(suppliesId)).toBe(sup0 - 5000);
      expect(await balance(travelId)).toBe(trv0 - 3000);
      const tb1 = await trialBalance();
      expect(Math.round(tb1.debit * 100)).toBe(Math.round(tb1.credit * 100));
      expect(tb1.debit).toBeGreaterThanOrEqual(tb0.debit);

      const got = await api().get(`/ob/credit-card-credits/${id}`);
      expect(got.status).toBe(200);
      expect(got.body.payee_id).toBe(vendorId);
      const list = await api().get(
        `/ob/credit-card-credits?card_account_id=${cardId}`,
      );
      expect(list.status).toBe(200);
      expect(list.body.credits.map((c: any) => c.id)).toContain(id);

      // Void: reversing rows, document kept, every account back where it was.
      const voided = await api().post(`/ob/credit-card-credits/${id}/void`, {
        reason: 'e2e',
      });
      expect(voided.status).toBe(201);
      expect(voided.body.status).toBe('voided');
      const after = await legs('CreditCardCredit', id);
      expect(after).toHaveLength(6);
      expect(sum(after, 1)).toBe(sum(after, 2));
      expect(await balance(cardId)).toBe(card0);
      expect(await balance(suppliesId)).toBe(sup0);
      expect(await balance(travelId)).toBe(trv0);
      const twice = await api().post(`/ob/credit-card-credits/${id}/void`, {});
      expect(errorType(twice)).toBe('CARD_CREDIT_ALREADY_VOIDED');

      // Delete hides it; the ledger keeps the original and the reversal.
      const del = await api().delete(`/ob/credit-card-credits/${id}`);
      expect(del.status).toBe(200);
      expect((await api().get(`/ob/credit-card-credits/${id}`)).status).toBe(
        404,
      );
      expect(await legs('CreditCardCredit', id)).toHaveLength(6);
    });

    it('delete of a posted credit voids it first (nothing hard-deleted)', async () => {
      const card0 = await balance(cardId);
      const res = await api().post('/ob/credit-card-credits', {
        cardAccountId: cardId,
        creditDate: today,
        lines: [{ accountId: suppliesId, amount: 12.34 }],
      });
      expect(res.status).toBe(201);
      expect(await balance(cardId)).toBe(card0 - 1234);
      const del = await api().delete(`/ob/credit-card-credits/${res.body.id}`);
      expect(del.status).toBe(200);
      expect(await balance(cardId)).toBe(card0);
      const rows = await legs('CreditCardCredit', res.body.id);
      expect(rows).toHaveLength(4);
      expect(sum(rows, 1)).toBe(sum(rows, 2));
    });

    it('refuses a zero total, a non-card account, the card as a line, sub-cent and a customer payee', async () => {
      const base = {
        cardAccountId: cardId,
        creditDate: today,
        lines: [{ accountId: suppliesId, amount: 10 }],
      };
      const cases: [object, string | null][] = [
        [
          {
            ...base,
            lines: [
              { accountId: suppliesId, amount: 10 },
              { accountId: travelId, amount: -10 },
            ],
          },
          'CARD_CREDIT_TOTAL_NOT_POSITIVE',
        ],
        [{ ...base, cardAccountId: checkingId }, 'CARD_CREDIT_ACCOUNT_INVALID'],
        [
          { ...base, lines: [{ accountId: cardId, amount: 10 }] },
          'CARD_CREDIT_LINE_ACCOUNT_INVALID',
        ],
        [
          { ...base, lines: [{ accountId: suppliesId, amount: 0 }] },
          'CARD_CREDIT_LINE_AMOUNT_INVALID',
        ],
        [{ ...base, lines: [{ accountId: suppliesId, amount: 1.005 }] }, null],
        [{ ...base, lines: [] }, null],
      ];
      for (const [body, code] of cases) {
        const res = await api().post('/ob/credit-card-credits', body);
        expect(res.status).toBe(400);
        if (code) expect(errorType(res)).toBe(code);
      }
      const customer = await api().post('/customers', {
        displayName: `P2 Customer ${uniq()}`,
        customerType: 'business',
        currencyCode: 'USD',
      });
      const bad = await api().post('/ob/credit-card-credits', {
        ...base,
        payeeId: idOf(customer.body),
      });
      expect(errorType(bad)).toBe('CARD_CREDIT_PAYEE_INVALID');
    });
  });

  describe('transfer and pay down', () => {
    it('transfer posts Cr from / Dr to, balanced; void restores; DELETE refused', async () => {
      const [chk0, sav0] = await Promise.all([
        balance(checkingId),
        balance(savingsId),
      ]);
      const res = await api().post('/ob/transfers', {
        date: today,
        fromAccountId: checkingId,
        toAccountId: savingsId,
        amount: 500,
        memo: 'Move to savings',
      });
      expect([200, 201]).toContain(res.status);
      const id = idOf(res.body);
      const rows = await legs('CashflowTransaction', id);
      expect(sum(rows, 1)).toBe(sum(rows, 2));
      expect(sum(rows, 1)).toBe(50000);
      expect(await balance(checkingId)).toBe(chk0 - 50000);
      expect(await balance(savingsId)).toBe(sav0 + 50000);

      const del = await api().delete(`/banking/transactions/${id}`);
      expect(errorType(del)).toBe('POSTED_DOCUMENT_CANNOT_BE_DELETED');
      const voided = await api().post(`/banking/transactions/${id}/void`, {
        reason: 'e2e',
      });
      expect([200, 201]).toContain(voided.status);
      expect(await balance(checkingId)).toBe(chk0);
      expect(await balance(savingsId)).toBe(sav0);
      expect((await api().get(`/banking/transactions/${id}`)).status).toBe(200);
    });

    it('pay down credit card: card and bank both fall by the amount', async () => {
      const [chk0, card0] = await Promise.all([
        balance(checkingId),
        balance(cardId),
      ]);
      const res = await api().post('/ob/transfers', {
        kind: 'pay_down_credit_card',
        date: today,
        fromAccountId: checkingId,
        toAccountId: cardId,
        amount: 300,
      });
      expect([200, 201]).toContain(res.status);
      expect(await balance(checkingId)).toBe(chk0 - 30000);
      expect(await balance(cardId)).toBe(card0 - 30000);
      const rows = await legs('CashflowTransaction', idOf(res.body));
      expect(sum(rows, 1)).toBe(sum(rows, 2));
    });

    it('refuses from = to, bad amounts, non-money accounts and a wrong pay-down', async () => {
      const tb0 = await trialBalance();
      const base = {
        date: today,
        fromAccountId: checkingId,
        toAccountId: savingsId,
        amount: 10,
      };
      const cases: [object, string | null][] = [
        [{ ...base, toAccountId: checkingId }, 'TRANSFER_SAME_ACCOUNT'],
        [{ ...base, amount: 0 }, 'TRANSFER_AMOUNT_INVALID'],
        [{ ...base, amount: -5 }, 'TRANSFER_AMOUNT_INVALID'],
        [{ ...base, amount: 10.001 }, null],
        [
          { ...base, fromAccountId: suppliesId },
          'TRANSFER_FROM_ACCOUNT_INVALID',
        ],
        [{ ...base, toAccountId: suppliesId }, 'TRANSFER_TO_ACCOUNT_INVALID'],
        [
          { ...base, kind: 'pay_down_credit_card' },
          'TRANSFER_TO_ACCOUNT_INVALID',
        ],
        [
          {
            ...base,
            kind: 'pay_down_credit_card',
            fromAccountId: cardId,
            toAccountId: cardId,
          },
          'TRANSFER_FROM_ACCOUNT_INVALID',
        ],
      ];
      for (const [body, code] of cases) {
        const res = await api().post('/ob/transfers', body);
        expect(res.status).toBe(400);
        if (code) expect(errorType(res)).toBe(code);
      }
      const tb1 = await trialBalance();
      expect(tb1).toEqual(tb0);
    });
  });
});
