import request = require('supertest');
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import {
  api,
  cancelLock,
  createCustomer,
  createServiceItem,
  createVendor,
  errorType,
  today,
  trialBalance,
  uniq,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks C1u: undoing a bank line voids what it posted instead of deleting it.
 * Uncategorize keeps the cashflow transaction's ledger rows plus a same-date reversal; unmatching an
 * invoice match voids the payment the match created. See docs/evenbooks/design/c1-undo-as-reversal.md.
 */
const patch = (url: string) =>
  request(app.getHttpServer())
    .patch(url)
    .set('organization-id', orgainzationId)
    .set('Authorization', AuthorizationHeader);
const body = (res: any) => res.body?.data ?? res.body;
const pick = (o: any, camel: string) =>
  o?.[camel] ?? o?.[camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)];
const cents = (v: unknown) =>
  Math.round(Number((v as any)?.amount ?? v ?? 0) * 100);

const account = async (name: string, accountType: string) => {
  const res = await api().post('/accounts', {
    name: `${name} ${uniq()}`,
    accountType,
  });
  expect([200, 201]).toContain(res.status);
  return Number(body(res).id);
};

const balance = async (id: number) =>
  cents(body(await api().get(`/accounts/${id}`)).amount);

/** GL rows of one document: [row id, account id, debit cents, credit cents, date]. */
const legs = async (referenceType: string, referenceId: number) => {
  const res = await api().get(
    `/reports/transactions-by-reference?referenceType=${referenceType}&referenceId=${referenceId}`,
  );
  expect(res.status).toBe(200);
  return (res.body.transactions || []).map((r: any) => ({
    accountId: Number(r.account_id),
    debit: cents(r.debit),
    credit: cents(r.credit),
  }));
};

/** Net (debit - credit) per account; empty when every account nets to zero. */
const nets = (
  rows: Array<{ accountId: number; debit: number; credit: number }>,
) => {
  const m = new Map<number, number>();
  rows.forEach((r) =>
    m.set(r.accountId, (m.get(r.accountId) ?? 0) + r.debit - r.credit),
  );
  return [...m.entries()].filter(([, v]) => v !== 0);
};

const ofx = (rows: Array<[string, string, string]>) =>
  'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD\n<BANKTRANLIST>\n' +
  rows
    .map(
      ([amt, fid, name]) =>
        `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${today.replace(/-/g, '')}<TRNAMT>${amt}<FITID>${fid}<NAME>${name}</STMTTRN>\n`,
    )
    .join('') +
  '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';

const lines = async (accountId: number, status: string) => {
  const res = await api().get(
    `/ob/bank-feed/transactions?account_id=${accountId}&status=${status}`,
  );
  expect(res.status).toBe(200);
  return (body(res).transactions || []) as any[];
};

/** Imports one line into For review and returns its id. */
const importLine = async (accountId: number, amount: string, name: string) => {
  const res = await api().post('/ob/bank-feed/imports', {
    accountId,
    content: ofx([[amount, `C1U-${uniq()}`, name]]),
  });
  expect([200, 201]).toContain(res.status);
  const line = (await lines(accountId, 'review')).find(
    (l) => l.description === name,
  );
  expect(line).toBeDefined();
  return Number(line.id);
};

const categorize = async (lineId: number, incomeId: number) => {
  const res = await api().post('/banking/categorize', {
    uncategorizedTransactionIds: [lineId],
    date: today,
    creditAccountId: incomeId,
    transactionType: 'OtherIncome',
  });
  expect([200, 201]).toContain(res.status);
};

/** The cashflow transaction a categorized line points at. */
const cashflowOf = async (accountId: number, lineId: number) => {
  const line = (await lines(accountId, 'categorized')).find(
    (l) => Number(l.id) === lineId,
  );
  expect(pick(line?.result, 'referenceType')).toBe('CashflowTransaction');
  return Number(pick(line.result, 'referenceId'));
};

const inReview = async (accountId: number, lineId: number) =>
  (await lines(accountId, 'review')).some((l) => Number(l.id) === lineId);

let incomeId: number;

describe('Evenbooks C1u undo as reversal (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
    incomeId = await account('C1U Other Income', 'other-income');
  });

  describe('uncategorize', () => {
    it('voids the cashflow transaction: GL rows kept, nets to zero, line back in For review', async () => {
      const bankId = await account('C1U Checking', 'bank');
      const name = `C1U DEPOSIT ${uniq()}`;
      const lineId = await importLine(bankId, '250.00', name);
      await categorize(lineId, incomeId);
      const cfId = await cashflowOf(bankId, lineId);
      const before = await legs('CashflowTransaction', cfId);
      expect(before).toHaveLength(2);
      expect(await balance(bankId)).toBe(25000);

      const res = await api().delete(`/banking/categorize/${lineId}`);
      expect(res.status).toBe(200);

      const after = await legs('CashflowTransaction', cfId);
      expect(after).toHaveLength(4);
      expect(nets(after)).toEqual([]);
      expect(await balance(bankId)).toBe(0);
      const tb = await trialBalance();
      expect(tb.debit).toBeCloseTo(tb.credit, 2);
      expect(await inReview(bankId, lineId)).toBe(true);

      const voided = await api().get(`/banking/transactions/${cfId}/void`);
      expect(voided.status).toBe(200);
      expect(pick(body(voided), 'reversedEntries')).toBe(2);
    });

    it('re-categorizing after an undo posts a new transaction and moves the bank once', async () => {
      const bankId = await account('C1U Checking', 'bank');
      const name = `C1U AGAIN ${uniq()}`;
      const lineId = await importLine(bankId, '40.00', name);
      await categorize(lineId, incomeId);
      const first = await cashflowOf(bankId, lineId);
      expect(
        (
          await api()
            .delete('/banking/categorize/bulk')
            .query({
              uncategorizedTransactionIds: [lineId],
            })
        ).status,
      ).toBe(200);
      await categorize(lineId, incomeId);
      const second = await cashflowOf(bankId, lineId);
      expect(second).not.toBe(first);
      expect(await balance(bankId)).toBe(4000);
      expect(nets(await legs('CashflowTransaction', first))).toEqual([]);
    });

    it('the bank-feed Undo voids the same way', async () => {
      const bankId = await account('C1U Checking', 'bank');
      const name = `C1U UNDO ${uniq()}`;
      const lineId = await importLine(bankId, '12.50', name);
      await categorize(lineId, incomeId);
      const cfId = await cashflowOf(bankId, lineId);
      const res = await api().post(
        `/ob/bank-feed/transactions/${lineId}/undo`,
        {},
      );
      expect([200, 201]).toContain(res.status);
      const after = await legs('CashflowTransaction', cfId);
      expect(after).toHaveLength(4);
      expect(nets(after)).toEqual([]);
      expect(await inReview(bankId, lineId)).toBe(true);
    });

    it('refuses a line whose transaction is in a completed reconciliation', async () => {
      const bankId = await account('C1U Reconciled', 'bank');
      const name = `C1U REC ${uniq()}`;
      const lineId = await importLine(bankId, '75.00', name);
      await categorize(lineId, incomeId);
      const cfId = await cashflowOf(bankId, lineId);
      const rec = await api().post('/banking/reconciliations', {
        accountId: bankId,
        startDate: today,
        endDate: today,
        endingBalance: 75,
      });
      expect([200, 201]).toContain(rec.status);
      const recId = Number(body(rec).id);
      const detail = body(await api().get(`/banking/reconciliations/${recId}`));
      const keys = (detail.transactions || []).map((r: any) => ({
        referenceType: pick(r, 'referenceType'),
        referenceId: pick(r, 'referenceId'),
        index: pick(r, 'index') ?? 0,
      }));
      const fin = await api().post(`/banking/reconciliations/${recId}/finish`, {
        transactions: keys,
        endingBalance: 75,
      });
      expect([200, 201]).toContain(fin.status);

      const res = await api().delete(`/banking/categorize/${lineId}`);
      expect(res.status).toBe(400);
      expect(errorType(res)).toBe('BANK_RECONCILIATION_TRANSACTION_LOCKED');
      expect(await legs('CashflowTransaction', cfId)).toHaveLength(2);
      expect(await balance(bankId)).toBe(7500);

      await api().post(`/banking/reconciliations/${recId}/undo`, {});
    });
  });

  describe('unmatch', () => {
    const invoiceDue = async (id: number) =>
      Number(pick(body(await api().get(`/sale-invoices/${id}`)), 'dueAmount'));

    it('voids the payment an invoice match created and re-opens the invoice', async () => {
      const bankId = await account('C1U Match', 'bank');
      const customerId = await createCustomer('C1U Customer');
      const itemId = await createServiceItem(90);
      const inv = await api().post('/sale-invoices', {
        customerId,
        invoiceDate: today,
        dueDate: today,
        invoiceNo: `C1U-${uniq()}`,
        delivered: true,
        branchId: 1,
        warehouseId: 1,
        entries: [{ index: 1, itemId, quantity: 1, rate: 90 }],
      });
      expect(inv.status).toBe(201);
      const invoiceId = Number(inv.body.id);
      const lineId = await importLine(bankId, '90.00', `C1U PAY ${uniq()}`);

      const match = await api().post('/banking/matching/match', {
        uncategorizedTransactions: [lineId],
        matchedTransactions: [
          { referenceType: 'SaleInvoice', referenceId: invoiceId },
        ],
      });
      expect([200, 201]).toContain(match.status);
      expect(await invoiceDue(invoiceId)).toBe(0);
      expect(await balance(bankId)).toBe(9000);
      const matched = (await lines(bankId, 'categorized')).find(
        (l) => Number(l.id) === lineId,
      );
      expect(matched).toBeDefined();

      const matches = pick(matched.result, 'matches') || [];
      const paymentRow = matches.find(
        (m: any) => pick(m, 'referenceType') === 'PaymentReceive',
      );
      expect(paymentRow).toBeDefined();
      const paymentId = Number(pick(paymentRow, 'referenceId'));

      const res = await patch(`/banking/matching/unmatch/${lineId}`);
      expect(res.status).toBe(200);
      expect(await invoiceDue(invoiceId)).toBe(90);
      expect(await balance(bankId)).toBe(0);
      expect(await inReview(bankId, lineId)).toBe(true);
      const payVoid = await api().get(`/payments-received/${paymentId}/void`);
      expect(payVoid.status).toBe(200);
      expect(pick(body(payVoid), 'reason')).toBe('Unmatch');
      const payLegs = await legs('PaymentReceive', paymentId);
      expect(payLegs.length).toBeGreaterThanOrEqual(4);
      expect(nets(payLegs)).toEqual([]);
      const tb = await trialBalance();
      expect(tb.debit).toBeCloseTo(tb.credit, 2);
    });

    const newInvoice = async (amount: number) => {
      const customerId = await createCustomer('C1U Customer');
      const itemId = await createServiceItem(amount);
      const inv = await api().post('/sale-invoices', {
        customerId,
        invoiceDate: today,
        dueDate: today,
        invoiceNo: `C1U-${uniq()}`,
        delivered: true,
        branchId: 1,
        warehouseId: 1,
        entries: [{ index: 1, itemId, quantity: 1, rate: amount }],
      });
      expect(inv.status).toBe(201);
      return Number(inv.body.id);
    };

    /** The created payment's id among a matched line's match rows. */
    const createdPayment = async (
      bankId: number,
      lineId: number,
      type: string,
    ) => {
      const matched = (await lines(bankId, 'categorized')).find(
        (l) => Number(l.id) === lineId,
      );
      expect(matched).toBeDefined();
      const row = (pick(matched.result, 'matches') || []).find(
        (m: any) => pick(m, 'referenceType') === type,
      );
      expect(row).toBeDefined();
      return Number(pick(row, 'referenceId'));
    };

    it('unmatching one line of a multi-line match unmatches the group and voids the payment once', async () => {
      const bankId = await account('C1U Group', 'bank');
      const invoiceId = await newInvoice(100);
      const lineA = await importLine(bankId, '50.00', `C1U GRP A ${uniq()}`);
      const lineB = await importLine(bankId, '50.00', `C1U GRP B ${uniq()}`);
      const match = await api().post('/banking/matching/match', {
        uncategorizedTransactions: [lineA, lineB],
        matchedTransactions: [
          { referenceType: 'SaleInvoice', referenceId: invoiceId },
        ],
      });
      expect([200, 201]).toContain(match.status);
      expect(await invoiceDue(invoiceId)).toBe(0);
      expect(await balance(bankId)).toBe(10000);
      const paymentId = await createdPayment(bankId, lineA, 'PaymentReceive');
      expect(await createdPayment(bankId, lineB, 'PaymentReceive')).toBe(
        paymentId,
      );

      const res = await patch(`/banking/matching/unmatch/${lineA}`);
      expect(res.status).toBe(200);
      expect(await inReview(bankId, lineA)).toBe(true);
      expect(await inReview(bankId, lineB)).toBe(true);
      expect(await invoiceDue(invoiceId)).toBe(100);
      expect(await balance(bankId)).toBe(0);
      const payVoid = await api().get(`/payments-received/${paymentId}/void`);
      expect(payVoid.status).toBe(200);
      expect(nets(await legs('PaymentReceive', paymentId))).toEqual([]);

      // Categorizing one line again moves the bank by that line only.
      await categorize(lineA, incomeId);
      expect(await balance(bankId)).toBe(5000);
      const tb = await trialBalance();
      expect(tb.debit).toBeCloseTo(tb.credit, 2);
    });

    it('voids the bill payment a bill match created and re-opens the bill', async () => {
      const bankId = await account('C1U Bill Match', 'bank');
      const vendorId = await createVendor('C1U Vendor');
      const itemId = await createServiceItem(60);
      const bill = await api().post('/bills', {
        vendorId,
        billDate: today,
        dueDate: today,
        billNumber: `C1U-${uniq()}`,
        open: true,
        branchId: 1,
        warehouseId: 1,
        entries: [{ index: 1, itemId, quantity: 1, rate: 60 }],
      });
      expect(bill.status).toBe(201);
      const billId = Number(bill.body.id);
      const billDue = async () =>
        Number(pick(body(await api().get(`/bills/${billId}`)), 'dueAmount'));
      const lineId = await importLine(bankId, '-60.00', `C1U BILL ${uniq()}`);
      const match = await api().post('/banking/matching/match', {
        uncategorizedTransactions: [lineId],
        matchedTransactions: [{ referenceType: 'Bill', referenceId: billId }],
      });
      expect([200, 201]).toContain(match.status);
      expect(await billDue()).toBe(0);
      expect(await balance(bankId)).toBe(-6000);
      const paymentId = await createdPayment(bankId, lineId, 'BillPayment');

      const res = await patch(`/banking/matching/unmatch/${lineId}`);
      expect(res.status).toBe(200);
      expect(await billDue()).toBe(60);
      expect(await balance(bankId)).toBe(0);
      expect(await inReview(bankId, lineId)).toBe(true);
      const payVoid = await api().get(`/bill-payments/${paymentId}/void`);
      expect(payVoid.status).toBe(200);
      expect(pick(body(payVoid), 'reason')).toBe('Unmatch');
      expect(nets(await legs('BillPayment', paymentId))).toEqual([]);
    });

    it('leaves a directly matched document untouched', async () => {
      const bankId = await account('C1U Direct', 'bank');
      const expenseAcct = await account('C1U Rent', 'expense');
      const exp = await api().post('/expenses', {
        referenceNo: `C1U-${uniq()}`,
        paymentDate: today,
        paymentAccountId: bankId,
        publish: true,
        categories: [{ index: 1, expenseAccountId: expenseAcct, amount: 33 }],
      });
      expect(exp.status).toBe(201);
      const expenseId = Number(exp.body.id);
      const lineId = await importLine(bankId, '-33.00', `C1U RENT ${uniq()}`);
      const match = await api().post('/banking/matching/match', {
        uncategorizedTransactions: [lineId],
        matchedTransactions: [
          { referenceType: 'Expense', referenceId: expenseId },
        ],
      });
      expect([200, 201]).toContain(match.status);
      const legsBefore = await legs('Expense', expenseId);

      const res = await patch(`/banking/matching/unmatch/${lineId}`);
      expect(res.status).toBe(200);
      expect(await legs('Expense', expenseId)).toEqual(legsBefore);
      expect(await balance(bankId)).toBe(-3300);
      expect(await inReview(bankId, lineId)).toBe(true);
      const isVoided = await api().get(`/expenses/${expenseId}/void`);
      expect(isVoided.status).toBe(404);
    });
  });
});
