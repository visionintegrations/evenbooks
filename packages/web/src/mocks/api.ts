/**
 * MOCK DATA LAYER (Phase 1).
 *
 * Every Phase 1 screen reads through these functions, so the screens render without an engine. Each
 * function has the shape the real call will have (async, returns plain data). Phase 2 replaces a function
 * body with an `api.GET(...)` call from `src/lib/api/client.ts` and a mapper; the screen does not change.
 *
 * State lives in memory and resets on reload.
 */
import { BANK_ACCOUNTS, FEED, type FeedStatus, type FeedTxn } from './fixtures/banking';
import { CUSTOMERS, PRODUCTS, TAX_RATES } from './fixtures/customers';
import { NOTIFICATIONS, ORGANIZATIONS } from './fixtures/company';
import * as dash from './fixtures/dashboard';
import { PNL_SECTIONS } from './fixtures/profit-and-loss';

export const IS_MOCK = true;

const latency = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

let feed: FeedTxn[] = structuredClone(FEED);
let nextInvoiceNo = 1043;

export const mockApi = {
  organizations: () => latency(ORGANIZATIONS),
  notifications: () => latency(NOTIFICATIONS),

  customers: () => latency(CUSTOMERS),
  products: () => latency(PRODUCTS),
  taxRates: () => latency(TAX_RATES),
  nextInvoiceNumber: () => latency(String(nextInvoiceNo)),
  saveInvoice: async (_invoice: unknown) => {
    const no = String(nextInvoiceNo++);
    return latency({ invoiceNo: no });
  },

  dashboard: () =>
    latency({
      bankAccounts: BANK_ACCOUNTS.map((a) => ({
        ...a,
        toReview: feed.filter((f) => f.accountId === a.id && f.status === 'review').length,
      })),
      pnl: dash.PROFIT_AND_LOSS_WIDGET,
      expenses: dash.EXPENSE_CATEGORIES,
      invoices: dash.INVOICES_WIDGET,
      sales: dash.SALES_TREND,
      arAging: dash.AR_AGING,
      apAging: dash.AP_AGING,
    }),

  bankAccounts: () =>
    latency(
      BANK_ACCOUNTS.map((a) => ({
        ...a,
        toReview: feed.filter((f) => f.accountId === a.id && f.status === 'review').length,
      })),
    ),
  feed: (accountId: string) => latency(feed.filter((f) => f.accountId === accountId)),
  setFeedStatus: (ids: string[], status: FeedStatus, result?: string) => {
    feed = feed.map((f) =>
      ids.includes(f.id) ? { ...f, status, result: status === 'review' ? undefined : result } : f,
    );
    return latency(true, 60);
  },
  deleteFeed: (ids: string[]) => {
    feed = feed.filter((f) => !ids.includes(f.id));
    return latency(true, 60);
  },

  profitAndLoss: () => latency(PNL_SECTIONS),
};

/** Test helper: reset in-memory state. */
export function resetMockState(): void {
  feed = structuredClone(FEED);
  nextInvoiceNo = 1043;
}
