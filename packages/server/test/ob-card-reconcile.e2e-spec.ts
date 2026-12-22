import type { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { app, orgainzationId } from './init-app-test';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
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
 * Evenbooks: reconcile a credit card on a real database. A card statement shows the amount owed, so a
 * charge raises the balance and a payment or a credit lowers it.
 */
// A race that fails once in a while must fail the run, not be retried away.
jest.retryTimes(0);

type Key = {
  referenceType: string;
  referenceId: number;
  index: number;
  accountTransactionId?: number;
};

const OK = [200, 201];
const CREDIT = 'CreditCardCredit';
const body = (res: any) => res.body?.data ?? res.body;
const pick = (o: any, camel: string) =>
  o?.[camel] ?? o?.[camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)];
const cents = (v: unknown) =>
  Math.round(Number((v as any)?.amount ?? v ?? 0) * 100);
const daysAgo = (n: number) =>
  new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);

let expenseId: number;
let vendorId: number;

const account = async (name: string, accountType: string) => {
  const res = await api().post('/accounts', {
    name: `${name} ${uniq()}`,
    accountType,
  });
  expect(OK).toContain(res.status);
  return Number(body(res).id);
};

const expenseBody = (cardId: number, amount: number, date = today) => ({
  exchangeRate: 1,
  paymentAccountId: cardId,
  payeeId: vendorId,
  referenceNo: `CR-${uniq()}`.slice(0, 30),
  publish: true,
  paymentDate: date,
  categories: [{ index: 1, expenseAccountId: expenseId, amount }],
});

const charge = async (cardId: number, amount: number, date = today) => {
  const res = await api().post('/expenses', expenseBody(cardId, amount, date));
  expect(res.status).toBe(201);
  return Number(body(res).id);
};

const cardCredit = async (cardId: number, amount: number, date = today) => {
  const res = await api().post('/ob/credit-card-credits', {
    cardAccountId: cardId,
    payeeId: vendorId,
    creditDate: date,
    lines: [{ accountId: expenseId, amount }],
  });
  expect(res.status).toBe(201);
  return Number(res.body.id);
};

const voidCredit = (id: number) =>
  api().post(`/ob/credit-card-credits/${id}/void`, { reason: 'Card e2e' });

const start = async (
  accountId: number,
  endingBalance: number,
  startDate = today,
  endDate = today,
) => {
  const res = await api().post('/banking/reconciliations', {
    accountId,
    startDate,
    endDate,
    endingBalance,
  });
  expect(OK).toContain(res.status);
  return Number(body(res).id);
};

const detail = async (id: number) => {
  const res = await api().get(`/banking/reconciliations/${id}`);
  expect(res.status).toBe(200);
  const { reconciliation: r, transactions, meta } = body(res);
  const rows = transactions as any[];
  const refOf = (row: any) =>
    `${pick(row, 'referenceType')}:${pick(row, 'referenceId')}`;
  return {
    status: r.status as string,
    beginning: cents(pick(r, 'beginningBalance')),
    cleared: cents(pick(r, 'clearedBalance')),
    difference: cents(pick(r, 'difference')),
    accountType: pick(meta, 'accountType'),
    rows: rows.map((row) => ({
      ref: refOf(row),
      key: row.key as string,
      checked: Boolean(pick(row, 'isChecked')),
      reconciled: Boolean(pick(row, 'isReconciled')),
      /** What the screen sends for a ticked row. */
      tick: {
        referenceType: pick(row, 'referenceType'),
        referenceId: pick(row, 'referenceId'),
        index: row.index,
        accountTransactionId: pick(row, 'accountTransactionId'),
      } as Key,
    })),
    refs: rows.map(refOf),
    /** The ledger row ids on the screen. */
    shown: rows.map((row) => Number(pick(row, 'accountTransactionId'))),
    checked: rows.filter((row) => pick(row, 'isChecked')).map(refOf),
    keyOf: (type: string, refId: number): Key => {
      const row = rows.find((x) => refOf(x) === `${type}:${refId}`);
      expect(row).toBeDefined();
      // With the ledger row id, as both apps send it.
      return {
        referenceType: type,
        referenceId: refId,
        index: row.index,
        accountTransactionId: pick(row, 'accountTransactionId'),
      };
    },
  };
};

const tick = async (
  id: number,
  transactions: Key[],
  displayedTransactionIds?: number[],
) => {
  const res = await api().put(`/banking/reconciliations/${id}`, {
    transactions,
    displayedTransactionIds,
  });
  expect(OK).toContain(res.status);
};
const finish = (id: number, dto: object = {}) =>
  api().post(`/banking/reconciliations/${id}/finish`, dto);
const undo = (id: number, dto: object = {}) =>
  api().post(`/banking/reconciliations/${id}/undo`, dto);

const expectBooksBalance = async () => {
  const tb = await trialBalance();
  expect(cents(tb.debit)).toBe(cents(tb.credit));
};

/** Runs work against the tenant database of the e2e company. */
const withTenantKnex = <T>(work: (knex: Knex) => Promise<T>): Promise<T> => {
  const cls = app.get(ClsService);
  const tenantKnex = app.get<() => Knex>(TENANCY_DB_CONNECTION);
  return cls.run(async () => {
    cls.set('organizationId', orgainzationId);
    await cls.resolveProxyProviders();
    return work(tenantKnex());
  });
};

describe('Reconcile a credit card (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
    expenseId = await account('Card Supplies', 'expense');
    vendorId = await createVendor('Card Outfitters');
  });

  it('starts, clears, finishes and carries the amount owed forward', async () => {
    const cardId = await account('Card Main', 'credit-card');
    const checkingId = await account('Card Checking', 'bank');
    const old = daysAgo(20);
    const big = await charge(cardId, 100, old);
    const small = await charge(cardId, 30, old);
    const credit = await cardCredit(cardId, 20, old);

    const first = await start(cardId, 80, daysAgo(25), daysAgo(15));
    const open = await detail(first);
    expect(open.accountType).toBe('credit-card');
    expect(open.beginning).toBe(0);
    expect(open.cleared).toBe(0);
    expect(open.refs.sort()).toEqual(
      [`Expense:${big}`, `Expense:${small}`, `${CREDIT}:${credit}`].sort(),
    );

    // The charge alone raises the amount owed; it cannot finish with a difference.
    await tick(first, [open.keyOf('Expense', big)]);
    const partial = await detail(first);
    expect([partial.cleared, partial.difference]).toEqual([10000, -2000]);
    expect((await finish(first)).status).toBe(400);
    expect((await detail(first)).status).toBe(open.status);

    // The credit lowers it to the statement balance.
    await tick(first, [open.keyOf('Expense', big), open.keyOf(CREDIT, credit)]);
    const ready = await detail(first);
    expect([ready.cleared, ready.difference]).toEqual([8000, 0]);
    expect(OK).toContain((await finish(first)).status);
    const done = await detail(first);
    expect(done.status).toBe('reconciled');
    expect(done.refs).toHaveLength(2);

    // Next statement: begins at 80, still offers the uncleared 30, and a payment of 50 lowers it.
    const pay = await api().post('/ob/transfers', {
      date: today,
      fromAccountId: checkingId,
      toAccountId: cardId,
      amount: 50,
    });
    expect(OK).toContain(pay.status);
    const second = await start(cardId, 60, daysAgo(14), today);
    const next = await detail(second);
    expect(next.beginning).toBe(8000);
    expect(next.refs).toHaveLength(2);
    expect(next.refs).toContain(`Expense:${small}`);
    const payRef = next.refs.find((r) => r !== `Expense:${small}`) as string;
    const [payType, payId] = payRef.split(':');
    await tick(second, [
      next.keyOf('Expense', small),
      next.keyOf(payType, Number(payId)),
    ]);
    expect(OK).toContain((await finish(second)).status);
    expect((await detail(second)).cleared).toBe(6000);

    // Undo: the later one first, then the first one opens again with its ticks.
    const early = await undo(first);
    expect(errorType(early)).toBe(
      'BANK_RECONCILIATION_LATER_RECONCILIATIONS_EXIST',
    );
    expect(OK).toContain((await undo(second)).status);
    const reopened = await detail(second);
    expect([reopened.status, reopened.beginning]).toEqual([open.status, 8000]);
    expect(OK).toContain((await undo(first, { cascade: true })).status);
    const again = await detail(first);
    expect(again.status).toBe(open.status);
    expect(again.checked.sort()).toEqual(
      [`Expense:${big}`, `${CREDIT}:${credit}`].sort(),
    );
    expect([again.cleared, again.difference]).toEqual([8000, 0]);
    await expectBooksBalance();
  });

  it('refuses to void a credit in a finished reconciliation, and unticks it in an open one', async () => {
    const cardId = await account('Card Void', 'credit-card');
    const chargeId = await charge(cardId, 100);
    const creditId = await cardCredit(cardId, 20);
    const id = await start(cardId, 80);
    const open = await detail(id);
    await tick(id, [
      open.keyOf('Expense', chargeId),
      open.keyOf(CREDIT, creditId),
    ]);
    expect(OK).toContain((await finish(id)).status);

    const refused = await voidCredit(creditId);
    expect(errorType(refused)).toBe('CARD_CREDIT_RECONCILED');
    expect((await detail(id)).status).toBe('reconciled');

    expect(OK).toContain((await undo(id)).status);
    expect(OK).toContain((await voidCredit(creditId)).status);
    const after = await detail(id);
    expect(after.checked).toEqual([`Expense:${chargeId}`]);
    expect([after.cleared, after.difference]).toEqual([10000, -2000]);
    expect(OK).toContain((await finish(id, { endingBalance: 100 })).status);
    await expectBooksBalance();
  });

  it('refuses to void a credit matched to a card feed line until it is unmatched', async () => {
    const cardId = await account('Card Feed', 'credit-card');
    const creditId = await cardCredit(cardId, 45);
    const name = `CARD ${uniq()}`;
    const imported = await api().post('/ob/bank-feed/imports', {
      accountId: cardId,
      content:
        'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD\n<BANKTRANLIST>\n' +
        `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${today.replace(/-/g, '')}<TRNAMT>45.00<FITID>CR-${uniq()}<NAME>${name}</STMTTRN>\n` +
        '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
    });
    expect(OK).toContain(imported.status);
    const listed = await api().get(
      `/ob/bank-feed/transactions?account_id=${cardId}&status=review`,
    );
    const line = body(listed).transactions.find(
      (l: any) => l.description === name,
    );
    const matched = await api().post(
      `/ob/bank-feed/transactions/${line.id}/match`,
      { matches: [{ referenceType: CREDIT, referenceId: creditId }] },
    );
    expect(OK).toContain(matched.status);

    // A matched row starts out ticked.
    const id = await start(cardId, -45);
    const open = await detail(id);
    expect(open.checked).toEqual([`${CREDIT}:${creditId}`]);
    expect([open.cleared, open.difference]).toEqual([-4500, 0]);

    expect(errorType(await voidCredit(creditId))).toBe('CARD_CREDIT_MATCHED');
    expect((await detail(id)).checked).toEqual([`${CREDIT}:${creditId}`]);

    const unmatched = await api().patch(
      `/banking/matching/unmatch/${line.id}`,
      {},
    );
    expect(OK).toContain(unmatched.status);
    expect(OK).toContain((await voidCredit(creditId)).status);
    const after = await detail(id);
    expect(after.checked).toEqual([]);
    expect(after.cleared).toBe(0);
    await expectBooksBalance();
  });

  it('keeps the tick of a document that is edited, though its ledger rows are new', async () => {
    const cardId = await account('Edited Tick', 'credit-card');
    const expense = await charge(cardId, 100);
    const id = await start(cardId, 120);
    const [before] = (await detail(id)).rows;
    await tick(id, [before.tick]);

    const edited = await api().put(
      `/expenses/${expense}`,
      expenseBody(cardId, 120),
    );
    expect(OK).toContain(edited.status);
    const after = await detail(id);
    expect(after.rows).toHaveLength(1);
    expect(after.rows[0].tick.accountTransactionId).not.toBe(
      before.tick.accountTransactionId,
    );
    expect(after.rows[0].checked).toBe(true);
    expect(OK).toContain((await finish(id)).status);
    expect((await detail(id)).cleared).toBe(12000);
    await expectBooksBalance();
  });

  // The original row and its reversal have the same reference and line index.
  describe.each([
    ['credit card', 'credit-card', CREDIT, -1],
    ['bank account', 'bank', 'BankDeposit', 1],
  ] as const)(
    'a voided document and its reversal on a %s',
    (_name, accountType, type, sign) => {
      /** A cleared row of 100 and a voided document of 20, in a reconciliation ending at 100. */
      const setup = async (endingBalance = 100) => {
        const accountId = await account('Void Pair', accountType);
        const post = async (amount: number) => {
          if (accountType === 'credit-card')
            return cardCredit(accountId, amount);
          const res = await api().post('/ob/bank-deposits', {
            depositAccountId: accountId,
            depositDate: today,
            lines: [{ accountId: expenseId, amount }],
          });
          expect(OK).toContain(res.status);
          return Number(body(res).id);
        };
        const keptId =
          accountType === 'credit-card'
            ? await charge(accountId, 100)
            : await post(100);
        const voidedId = await post(20);
        const voided =
          accountType === 'credit-card'
            ? await voidCredit(voidedId)
            : await api().post(`/ob/bank-deposits/${voidedId}/void`, {
                reason: 'Pair e2e',
              });
        expect(OK).toContain(voided.status);

        const id = await start(accountId, endingBalance);
        const open = await detail(id);
        const pair = open.rows.filter((r) => r.ref === `${type}:${voidedId}`);
        const kept = open.rows.filter((r) => !pair.includes(r));
        expect(open.rows).toHaveLength(3);
        expect(pair).toHaveLength(2);
        expect(kept[0].ref.endsWith(`:${keptId}`)).toBe(true);
        return { accountId, id, pair, kept: kept[0], rows: open.rows };
      };

      const linkedIds = (id: number) =>
        withTenantKnex(async (knex) => {
          const links = await knex('bankReconciliationTransactions')
            .where('reconciliationId', id)
            .select('accountTransactionId');
          return links.map((l: any) => Number(l.accountTransactionId)).sort();
        });
      const idsOf = (rows: { tick: Key }[]) =>
        rows.map((r) => Number(r.tick.accountTransactionId)).sort();
      const report = async (id: number) =>
        body(await api().get(`/ob/reconciliations/${id}/report`)).summary;
      const count = (summary: any, name: string) => pick(summary, name).count;

      it('finishes with both ticked, reconciles both, and undo releases both', async () => {
        const s = await setup();
        expect(new Set(s.rows.map((r) => r.key)).size).toBe(3);

        await tick(
          s.id,
          s.rows.map((r) => r.tick),
        );
        const ready = await detail(s.id);
        expect(ready.checked).toHaveLength(3);
        expect([ready.cleared, ready.difference]).toEqual([10000, 0]);

        const finished = await finish(s.id, {
          transactions: s.rows.map((r) => r.tick),
          endingBalance: 100,
        });
        expect(OK).toContain(finished.status);
        const done = await detail(s.id);
        expect(done.status).toBe('reconciled');
        expect(done.rows.map((r) => r.reconciled)).toEqual([true, true, true]);
        expect([done.cleared, done.difference]).toEqual([10000, 0]);
        expect(await linkedIds(s.id)).toEqual(idsOf(s.rows));
        const summary = await report(s.id);
        expect(count(summary, 'paymentsCleared')).toBe(sign < 0 ? 2 : 1);
        expect(count(summary, 'depositsCleared')).toBe(sign < 0 ? 1 : 2);
        expect(count(summary, 'unclearedAsOfStatementDate')).toBe(0);

        expect(OK).toContain((await undo(s.id)).status);
        expect(await linkedIds(s.id)).toEqual([]);
        const again = await detail(s.id);
        expect(again.rows.map((r) => r.checked)).toEqual([true, true, true]);
        expect(again.rows.map((r) => r.reconciled)).toEqual([
          false,
          false,
          false,
        ]);
        expect(again.difference).toBe(0);
        expect(OK).toContain((await finish(s.id)).status);
        expect(await linkedIds(s.id)).toEqual(idsOf(s.rows));
        await expectBooksBalance();
      });

      it('counts only the row that is ticked, and leaves the other one open', async () => {
        const s = await setup();
        // Rows come in posting order, so the original is first.
        const [original, reversal] = s.pair;
        await tick(s.id, [s.kept.tick, original.tick], idsOf(s.rows));
        const one = await detail(s.id);
        expect(one.rows.filter((r) => r.checked).map((r) => r.key)).toEqual(
          s.rows
            .filter((r) => r === s.kept || r === original)
            .map((r) => r.key),
        );
        const cleared = 10000 + sign * 2000;
        expect([one.cleared, one.difference]).toEqual([
          cleared,
          10000 - cleared,
        ]);
        const draft = await report(s.id);
        expect(cents(pick(draft, 'clearedBalance'))).toBe(cleared);
        expect(count(draft, 'unclearedAsOfStatementDate')).toBe(1);
        expect(errorType(await finish(s.id))).toBe(
          'BANK_RECONCILIATION_DIFFERENCE_NOT_ZERO',
        );

        // A statement that really shows the one row can be finished with it.
        const finished = await finish(s.id, {
          transactions: [s.kept.tick, original.tick],
          displayedTransactionIds: idsOf(s.rows),
          endingBalance: cleared / 100,
        });
        expect(OK).toContain(finished.status);
        expect(await linkedIds(s.id)).toEqual(idsOf([s.kept, original]));
        const summary = await report(s.id);
        expect(cents(pick(summary, 'clearedBalance'))).toBe(cleared);
        expect(count(summary, 'unclearedAsOfStatementDate')).toBe(1);

        const tomorrow = daysAgo(-1);
        const next = await detail(
          await start(s.accountId, 100, tomorrow, tomorrow),
        );
        expect(next.rows.map((r) => r.key)).toEqual([reversal.key]);
        await expectBooksBalance();
      });

      it('still reads ticks without a ledger row id: they mean both rows', async () => {
        const s = await setup();
        const old = ({ accountTransactionId: _id, ...key }: Key) => key;
        // A draft saved by an earlier version.
        await withTenantKnex((knex) =>
          knex('bankReconciliations')
            .where('id', s.id)
            .update({
              draftTransactions: JSON.stringify(s.rows.map((r) => old(r.tick))),
            }),
        );
        const saved = await detail(s.id);
        expect(saved.rows.map((r) => r.checked)).toEqual([true, true, true]);
        expect([saved.cleared, saved.difference]).toEqual([10000, 0]);
        expect(OK).toContain((await finish(s.id)).status);
        expect(await linkedIds(s.id)).toEqual(idsOf(s.rows));
      });
    },
  );

  it('refuses the ticks of a screen that has not seen a void, on finish and on save', async () => {
    const cardId = await account('Stale Screen', 'credit-card');
    const chargeId = await charge(cardId, 100);
    const creditId = await cardCredit(cardId, 20);
    const id = await start(cardId, 80);
    const stale = await detail(id);
    const sent = {
      transactions: [
        stale.keyOf('Expense', chargeId),
        stale.keyOf(CREDIT, creditId),
      ],
      displayedTransactionIds: stale.shown,
      endingBalance: 80,
    };
    const save = (dto: object) =>
      api().put(`/banking/reconciliations/${id}`, dto);
    expect(OK).toContain((await save(sent)).status);
    expect(OK).toContain((await voidCredit(creditId)).status);

    const unseen = { ...sent, displayedTransactionIds: undefined };
    for (const dto of [sent, unseen]) {
      expect(errorType(await finish(id, dto))).toBe(
        'BANK_RECONCILIATION_TRANSACTIONS_CHANGED',
      );
      expect(errorType(await save(dto))).toBe(
        'BANK_RECONCILIATION_TRANSACTIONS_CHANGED',
      );
    }
    const after = await detail(id);
    expect(after.status).toBe(stale.status);
    expect(after.checked).toEqual([`Expense:${chargeId}`]);
    expect([after.cleared, after.difference]).toEqual([10000, -2000]);

    // The reloaded screen shows the pair and can finish with all of it.
    const whole = await finish(id, {
      transactions: after.rows.map((r) => r.tick),
      displayedTransactionIds: after.shown,
      endingBalance: 100,
    });
    expect(OK).toContain(whole.status);
    expect((await detail(id)).rows).toHaveLength(3);
    await expectBooksBalance();
  });

  describe('finish and void at the same time', () => {
    /** A card with a charge of 100 and a credit of 20, both ticked, ready to finish at 80. */
    const readyToFinish = async () => {
      const cardId = await account('Card Race', 'credit-card');
      const chargeId = await charge(cardId, 100);
      const creditId = await cardCredit(cardId, 20);
      const id = await start(cardId, 80);
      const open = await detail(id);
      const keys = [
        open.keyOf('Expense', chargeId),
        open.keyOf(CREDIT, creditId),
      ];
      await tick(id, keys);
      return { chargeId, creditId, id, keys };
    };

    /** Exactly one of the two wins, and the books say the same as the answers. */
    const expectOneWinner = async (
      s: Awaited<ReturnType<typeof readyToFinish>>,
      finished: any,
      voided: any,
    ) => {
      const statuses = [finished.status, voided.status];
      expect(statuses.filter((x) => x >= 500)).toEqual([]);
      expect(statuses.filter((x) => OK.includes(x))).toHaveLength(1);

      const rec = await detail(s.id);
      const credit = body(
        await api().get(`/ob/credit-card-credits/${s.creditId}`),
      );
      if (OK.includes(finished.status)) {
        expect(errorType(voided)).toBe('CARD_CREDIT_RECONCILED');
        expect(credit.status).toBe('posted');
        expect(rec.status).toBe('reconciled');
        expect(rec.refs.sort()).toEqual(
          [`Expense:${s.chargeId}`, `${CREDIT}:${s.creditId}`].sort(),
        );
        expect([rec.cleared, rec.difference]).toEqual([8000, 0]);
        return 'finish';
      }
      expect(credit.status).toBe('voided');
      expect(rec.status).not.toBe('reconciled');
      expect(rec.checked).toEqual([`Expense:${s.chargeId}`]);
      expect([rec.cleared, rec.difference]).toEqual([10000, -2000]);
      return 'void';
    };

    // Both requests are made to wait on the reconciliation row, so they really overlap.
    it.each([
      ['finish', 'saved ticks'],
      ['void', 'saved ticks'],
      ['finish', 'sent ticks'],
      ['void', 'sent ticks'],
    ] as const)(
      'the %s that asked first wins when both wait for the lock (%s)',
      async (firstIn, ticks) => {
        const s = await readyToFinish();
        const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const requests = await withTenantKnex(async (knex) => {
          const trx = await knex.transaction();
          try {
            await trx('bankReconciliations').where('id', s.id).forUpdate();
            // `.then` sends a supertest request.
            const run = {
              finish: () =>
                finish(
                  s.id,
                  ticks === 'sent ticks' ? { transactions: s.keys } : {},
                ).then((r) => r),
              void: () => voidCredit(s.creditId).then((r) => r),
            };
            const a = run[firstIn]();
            await pause(700);
            const b = run[firstIn === 'finish' ? 'void' : 'finish']();
            await pause(700);
            return firstIn === 'finish' ? [a, b] : [b, a];
          } finally {
            await trx.rollback();
          }
        });
        const [finished, voided] = await Promise.all(requests);
        expect(await expectOneWinner(s, finished, voided)).toBe(firstIn);
      },
    );

    it('has one winner in every round, whatever the timing', async () => {
      const winners: string[] = [];
      for (const lead of [-40, -20, -10, -5, 0, 0, 5, 10, 20, 40]) {
        const s = await readyToFinish();
        const after = (ms: number) =>
          new Promise((r) => setTimeout(r, Math.max(0, ms)));
        const [finished, voided] = await Promise.all([
          after(-lead).then(() => finish(s.id)),
          after(lead).then(() => voidCredit(s.creditId)),
        ]);
        winners.push(await expectOneWinner(s, finished, voided));
      }
      expect(winners).toHaveLength(10);
      await expectBooksBalance();
    });
  });
});
