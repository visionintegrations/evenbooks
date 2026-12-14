import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Evenbooks M7.4b: set only by the QuickBooks migration import (M1, `source` qbo / qbo-*) while it
 * creates or edits historical bills. Those bills were approved in the source system, so the
 * approval gate lets them post and records this reason as a `bypassed` history row.
 */
const bypass = new AsyncLocalStorage<string>();

export const runWithBillApprovalBypass = <T>(
  reason: string,
  work: () => Promise<T>,
) => bypass.run(reason, work);

export const billApprovalBypassReason = (): string | null =>
  bypass.getStore() || null;
