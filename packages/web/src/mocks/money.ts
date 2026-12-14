/**
 * Sample-data money movement source (M8 P2) for demo sessions. In memory, invented data; it mirrors the engine's
 * rules closely enough for the forms (items leave the waiting list when deposited and come back on void). Nothing
 * here posts to a ledger.
 */
import type { MoneySource } from '@/data/money/source';
import type { BankDeposit, CardCredit, Transfer, UndepositedItem } from '@/data/money/types';
import { addDays, todayIso } from '@/lib/dates';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

const item = (
  id: string,
  daysAgo: number,
  customerId: string,
  customerName: string,
  amount: number,
  referenceNo = '',
): UndepositedItem => ({
  type: 'payment_received',
  id,
  key: `payment_received:${id}`,
  date: addDays(todayIso(), -daysAgo),
  number: id,
  referenceNo,
  customerId,
  customerName,
  amount,
});

const seedItems = (): UndepositedItem[] => [
  item('5001', 6, 'c01', 'Avery Chen', 42_500, '1182'),
  item('5002', 3, 'c02', 'Lakeside Community Center', 118_000, '20931'),
  item('5003', 1, 'c01', 'Avery Chen', 9_950),
];

let waiting = seedItems();
let held = new Map<string, UndepositedItem[]>();
let deposits: BankDeposit[] = [];
let transfers: Transfer[] = [];
let credits: CardCredit[] = [];
let seq = 900;

const notFound = (what: string) => Promise.reject(new Error(`The ${what} was not found.`));

export const mockMoney: MoneySource = {
  undepositedItems: () => latency([...waiting].sort((a, b) => a.date.localeCompare(b.date))),
  bankDeposit: (id) => {
    const d = deposits.find((x) => x.id === id);
    return d ? latency(d) : notFound('deposit');
  },
  saveBankDeposit: (input) => {
    const picked = waiting.filter((w) => input.items.some((i) => i.type === w.type && i.id === w.id));
    if (picked.length !== input.items.length)
      return Promise.reject(new Error('A payment in this deposit was already deposited.'));
    const itemsTotal = picked.reduce((s, i) => s + i.amount, 0);
    const linesTotal = input.lines.reduce((s, l) => s + l.amount, 0);
    const total = itemsTotal + linesTotal - (input.cashBackAccountId ? input.cashBackAmount : 0);
    if (total <= 0) return Promise.reject(new Error('The deposit total must be more than zero.'));
    const id = String(++seq);
    const d: BankDeposit = {
      id,
      depositAccountId: input.depositAccountId,
      depositDate: input.depositDate,
      referenceNo: input.referenceNo,
      memo: input.memo,
      cashBackAccountId: input.cashBackAccountId,
      cashBackAmount: input.cashBackAccountId ? input.cashBackAmount : 0,
      cashBackMemo: input.cashBackMemo,
      total,
      status: 'posted',
      lines: [
        ...picked.map((p, i) => ({
          id: `${id}-${i}`,
          type: p.type,
          sourceId: p.id,
          accountId: 'undeposited',
          receivedFromId: p.customerId,
          description: '',
          paymentMethod: '',
          referenceNo: p.referenceNo,
          amount: p.amount,
        })),
        ...input.lines.map((l, i) => ({
          id: `${id}-o${i}`,
          type: 'other',
          sourceId: null,
          ...l,
        })),
      ],
    };
    waiting = waiting.filter((w) => !picked.includes(w));
    held.set(id, picked);
    deposits = [...deposits, d];
    return latency(d);
  },
  voidBankDeposit: (id) => {
    const d = deposits.find((x) => x.id === id);
    if (!d) return notFound('deposit');
    if (d.status === 'voided') return Promise.reject(new Error('This deposit is already voided.'));
    waiting = [...waiting, ...(held.get(id) ?? [])];
    held.delete(id);
    const v: BankDeposit = { ...d, status: 'voided' };
    deposits = deposits.map((x) => (x.id === id ? v : x));
    return latency(v);
  },
  transfer: (id) => {
    const t = transfers.find((x) => x.id === id);
    return t ? latency(t) : notFound('transfer');
  },
  saveTransfer: (input) => {
    if (input.fromAccountId === input.toAccountId)
      return Promise.reject(new Error('Choose two different accounts.'));
    const t: Transfer = {
      id: String(++seq),
      date: input.date,
      fromAccountId: input.fromAccountId,
      toAccountId: input.toAccountId,
      amount: input.amount,
      memo: input.memo,
      referenceNo: '',
      transactionNumber: '',
      status: 'posted',
    };
    transfers = [...transfers, t];
    return latency(t);
  },
  voidTransfer: (id) => {
    const t = transfers.find((x) => x.id === id);
    if (!t) return notFound('transfer');
    const v: Transfer = { ...t, amount: 0, status: 'voided' };
    transfers = transfers.map((x) => (x.id === id ? v : x));
    return latency(v);
  },
  cardCredit: (id) => {
    const c = credits.find((x) => x.id === id);
    return c ? latency(c) : notFound('credit card credit');
  },
  saveCardCredit: (input) => {
    const total = input.lines.reduce((s, l) => s + l.amount, 0);
    if (total <= 0) return Promise.reject(new Error('The total must be more than zero.'));
    const id = String(++seq);
    const c: CardCredit = {
      id,
      cardAccountId: input.cardAccountId,
      payeeId: input.payeeId,
      creditDate: input.creditDate,
      referenceNo: input.referenceNo,
      memo: input.memo,
      total,
      status: 'posted',
      lines: input.lines.map((l, i) => ({ id: `${id}-${i}`, ...l })),
    };
    credits = [...credits, c];
    return latency(c);
  },
  voidCardCredit: (id) => {
    const c = credits.find((x) => x.id === id);
    if (!c) return notFound('credit card credit');
    if (c.status === 'voided') return Promise.reject(new Error('This credit is already voided.'));
    const v: CardCredit = { ...c, status: 'voided' };
    credits = credits.map((x) => (x.id === id ? v : x));
    return latency(v);
  },
};

/** Test hook: back to the seeded sample state. */
export function resetMoneyMock(): void {
  waiting = seedItems();
  held = new Map();
  deposits = [];
  transfers = [];
  credits = [];
  seq = 900;
}
