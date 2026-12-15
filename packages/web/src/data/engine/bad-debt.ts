/** M8 P9b (G22): bad-debt write-off of an invoice's open balance (`/api/sale-invoices/:id/writeoff`). */
import type { InvoiceWriteOffInput } from '../types';
import { request } from './http';

export async function writeOffInvoice(id: string, input: InvoiceWriteOffInput): Promise<void> {
  const reason = input.reason.trim();
  await request('POST', '/api/sale-invoices/{id}/writeoff', {
    path: { id },
    body: {
      expenseAccountId: Number(input.expenseAccountId),
      date: input.date,
      ...(reason ? { reason } : {}),
    },
  });
}

/** Cancels the write-off: the engine keeps its journal lines and posts a same-date reversal. */
export async function cancelInvoiceWriteOff(id: string): Promise<void> {
  await request('POST', '/api/sale-invoices/{id}/cancel-writeoff', { path: { id } });
}
