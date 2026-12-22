import {
  ledgerRowKeyOf,
  resolveTicks,
  tickedRowIds,
  toTick,
} from './reconciliationTicks';

const row = (id: number, referenceId = 7, index = 1) => ({
  id,
  referenceType: 'BankDeposit',
  referenceId,
  index,
});
const tick = (accountTransactionId?: number, referenceId = 7) =>
  toTick({
    referenceType: 'BankDeposit',
    referenceId,
    index: 1,
    accountTransactionId,
  });
const ids = (rows: ReturnType<typeof row>[], ...ticks: any[]) => [
  ...tickedRowIds(rows, ticks),
];

describe('reconciliation ticks', () => {
  const pair = [row(1), row(2)];

  it('gives the two rows of a voided document different keys', () => {
    expect(ledgerRowKeyOf(pair[0])).not.toBe(ledgerRowKeyOf(pair[1]));
  });

  it('reads a tick with a row id as that row only', () => {
    expect(ids(pair, tick(2))).toEqual([2]);
    expect(ids(pair, tick(1), tick(2))).toEqual([1, 2]);
  });

  it('reads a tick without a row id as every row with the key', () => {
    expect(ids([...pair, row(3, 8), row(4, 7, 2)], tick())).toEqual([1, 2]);
  });

  it('follows an edited document to its new row', () => {
    expect(ids([row(9)], tick(1))).toEqual([9]);
  });

  it('does not guess between several rows when the ticked one is gone', () => {
    expect(resolveTicks(pair, [tick(99)])[0].ids).toEqual([]);
  });

  it('counts repeated ticks once', () => {
    expect(ids(pair, tick(1), tick(1), tick())).toEqual([1, 2]);
  });

  it('reads numbers stored as text', () => {
    const stored = {
      referenceType: 'BankDeposit',
      referenceId: '7' as any,
      index: '1' as any,
      accountTransactionId: '2' as any,
    };
    expect(ids(pair, stored)).toEqual([2]);
  });

  it('leaves out an unknown row id', () => {
    expect(tick()).toEqual({
      referenceType: 'BankDeposit',
      referenceId: 7,
      index: 1,
    });
    expect(
      toTick({
        referenceType: 'BankDeposit',
        referenceId: 7,
        accountTransactionId: null,
      }),
    ).toEqual({ referenceType: 'BankDeposit', referenceId: 7, index: 0 });
  });
});
