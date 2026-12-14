/**
 * Customer deposit (retainer) rules for the web forms, pure and in integer cents. They mirror the engine checks
 * (design/b1-deposits-retainers.md) so the user sees the problem before saving; the engine stays the authority.
 */
import type { Cents } from '@/lib/money';
import { formatMoney } from '@/lib/money';
import type { CustomerDepositStatus, OpenInvoice } from '@/data/types';
import type { Allocation } from '@/features/payments/payment-allocation';

export function depositProblems(input: {
  customerId: string;
  depositDate: string;
  depositAccountId: string;
  amount: Cents;
}): Record<string, string> {
  const errs: Record<string, string> = {};
  if (!input.customerId) errs.customerId = 'Choose a customer';
  if (!input.depositDate) errs.depositDate = 'Enter the date received';
  if (!input.depositAccountId) errs.depositAccountId = 'Choose an account to deposit to';
  if (!(input.amount > 0)) errs.amount = 'Enter an amount more than zero';
  return errs;
}

/** Problems that block applying a deposit to invoices; empty when valid. */
export function applyProblems(input: {
  remaining: Cents;
  depositDate: string;
  date: string;
  invoices: OpenInvoice[];
  alloc: Allocation;
}): string[] {
  const problems: string[] = [];
  const total = Object.values(input.alloc).reduce((s, v) => s + (v > 0 ? v : 0), 0);
  if (total <= 0) return ['Enter an amount to apply to at least one invoice.'];
  if (input.date && input.date < input.depositDate)
    problems.push('The date can’t be before the deposit date.');
  for (const inv of input.invoices) {
    const amount = input.alloc[inv.id] ?? 0;
    if (amount <= 0) continue;
    if (amount > inv.balance)
      problems.push(`Invoice ${inv.invoiceNo}: the amount is more than its open balance.`);
    if (input.date && input.date < inv.invoiceDate)
      problems.push(`Invoice ${inv.invoiceNo}: the date can’t be before the invoice date.`);
  }
  if (total > input.remaining)
    problems.push(
      `The amounts are more than the unused deposit (${formatMoney(input.remaining, { symbol: true })}).`,
    );
  return problems;
}

export function refundProblems(input: {
  remaining: Cents;
  depositDate: string;
  date: string;
  accountId: string;
  amount: Cents;
}): Record<string, string> {
  const errs: Record<string, string> = {};
  if (!input.accountId) errs.accountId = 'Choose the account the refund is paid from';
  if (!(input.amount > 0)) errs.amount = 'Enter an amount more than zero';
  else if (input.amount > input.remaining)
    errs.amount = `The refund is more than the unused deposit (${formatMoney(input.remaining, { symbol: true })}).`;
  if (input.date && input.date < input.depositDate) errs.date = 'The date can’t be before the deposit date.';
  return errs;
}

/** The invoice form's Deposit field (money received with the invoice). */
export function invoiceDepositProblems(
  total: Cents,
  deposit: Cents,
  depositAccountId: string,
): string | null {
  if (deposit < 0) return 'The deposit can’t be negative.';
  if (deposit === 0) return null;
  if (deposit > total) return 'The deposit can’t be more than the invoice total.';
  if (!depositAccountId) return 'Choose an account to deposit to.';
  return null;
}

export function depositStatusLabel(status: CustomerDepositStatus): string {
  switch (status) {
    case 'open':
      return 'Unapplied';
    case 'partially_applied':
      return 'Partially applied';
    case 'closed':
      return 'Applied';
    case 'voided':
      return 'Voided';
  }
}
