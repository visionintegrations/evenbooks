/**
 * Sample data for M8 P6 (design/m8-p6-find-fix.md): search over the in-memory customers, vendors and invoices, and
 * read-only received and bill payments. Sample payments keep no invoice lines, so editing and voiding need a
 * signed-in company.
 */
import type { DataSource } from '@/data/source';
import type { EngineSearchResult } from '@/data/types';

type FindFix = Pick<
  DataSource,
  | 'search'
  | 'payment'
  | 'updatePayment'
  | 'voidPayment'
  | 'billPayment'
  | 'updateBillPayment'
  | 'voidBillPayment'
>;

const READ_ONLY = 'Sample data: sign in to a company to change or void a payment.';

export function makeFindFixMock(source: () => DataSource): FindFix {
  return {
    search: async (q, limit = 10) => {
      const s = q.trim().toLowerCase();
      if (!s) return [];
      const [customers, vendors, invoices] = await Promise.all([
        source().customers(),
        source().allVendors(),
        source().invoices(),
      ]);
      const out: EngineSearchResult[] = [
        ...customers
          .filter((c) => c.displayName.toLowerCase().includes(s))
          .map<EngineSearchResult>((c) => ({
            type: 'customer',
            id: c.id,
            title: c.displayName,
            subtitle: c.company ?? '',
            amount: null,
            date: null,
            matchedOn: 'name',
          })),
        ...vendors
          .filter((v) => v.displayName.toLowerCase().includes(s))
          .map<EngineSearchResult>((v) => ({
            type: 'vendor',
            id: v.id,
            title: v.displayName,
            subtitle: '',
            amount: null,
            date: null,
            matchedOn: 'name',
          })),
        ...invoices
          .filter((i) => i.invoiceNo.toLowerCase().includes(s) || i.customerName.toLowerCase().includes(s))
          .map<EngineSearchResult>((i) => ({
            type: 'invoice',
            id: i.id,
            title: `Invoice ${i.invoiceNo}`,
            subtitle: i.customerName,
            amount: i.total,
            date: i.invoiceDate,
            matchedOn: 'number',
          })),
      ];
      return out.slice(0, limit);
    },
    payment: async (id) => {
      const p = (await source().payments()).find((x) => x.id === id);
      if (!p) throw new Error('This payment no longer exists.');
      const customer = (await source().customers()).find((c) => c.id === p.customerId);
      return {
        id: p.id,
        paymentNo: p.paymentNo,
        customerId: p.customerId,
        customerName: customer?.displayName ?? '',
        paymentDate: p.paymentDate,
        amount: p.amount,
        referenceNo: '',
        depositAccountId: (await source().depositAccounts())[0]?.id ?? '',
        memo: '',
        entries: [],
        invoices: await source().openInvoices(p.customerId),
        voided: false,
      };
    },
    updatePayment: () => Promise.reject(new Error(READ_ONLY)),
    voidPayment: () => Promise.reject(new Error(READ_ONLY)),
    billPayment: async (id) => {
      const p = (await source().billPayments()).find((x) => x.id === id);
      if (!p) throw new Error('This bill payment no longer exists.');
      return {
        id: p.id,
        paymentNo: p.paymentNo,
        vendorId: p.vendorId,
        vendorName: p.vendorName,
        paymentDate: p.paymentDate,
        paymentAccountId: (await source().depositAccounts())[0]?.id ?? '',
        memo: '',
        amount: p.amount,
        entries: [],
        bills: [],
        voided: false,
      };
    },
    updateBillPayment: () => Promise.reject(new Error(READ_ONLY)),
    voidBillPayment: () => Promise.reject(new Error(READ_ONLY)),
  };
}
