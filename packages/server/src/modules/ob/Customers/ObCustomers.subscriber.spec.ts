import { EVENT_LISTENER_METADATA } from '@nestjs/event-emitter/dist/constants';
import {
  ObCustomersSubscriber,
  isMissingTableError,
} from './ObCustomers.subscriber';

const terms: Record<number, any> = {
  1: { id: 1, type: 'days', dueDays: 0, active: true },
  3: { id: 3, type: 'days', dueDays: 30, active: true },
  4: { id: 4, type: 'days', dueDays: 60, active: true },
  9: { id: 9, type: 'days', dueDays: 90, active: false },
};
const noTable = () =>
  Object.assign(new Error('no such table'), {
    nativeError: {
      code: 'ER_NO_SUCH_TABLE',
      sqlMessage:
        "Table 'bigcapital_tenant_x.OB_CUSTOMER_PROFILES' doesn't exist",
    },
  });

const makeSubscriber = (profile: any, defaultTerm: any = null) => {
  const paymentTerms = {
    findTerm: jest.fn(async (id: number) => terms[id] || null),
    getDefaultTerm: jest.fn(async () => defaultTerm),
  };
  const profiles = {
    getProfileRow: jest.fn(async () => profile),
    assertNoSubCustomers: jest.fn(),
  };
  return new ObCustomersSubscriber(paymentTerms as any, profiles as any);
};

describe('ObCustomersSubscriber.applyPaymentTerms', () => {
  it('fills a missing due date from the customer term and records it', async () => {
    const sub = makeSubscriber({ paymentTermId: 3 });
    const dto: any = { invoiceDate: '2026-01-15' };
    await sub.applyPaymentTerms({
      customer: { id: 9 } as any,
      saleInvoiceDTO: dto,
    });
    expect(dto.dueDate).toBe('2026-02-14');
    expect(dto.paymentTermId).toBe(3);
  });

  it('keeps an explicit due date', async () => {
    const sub = makeSubscriber({ paymentTermId: 3 });
    const dto: any = { invoiceDate: '2026-01-15', dueDate: '2026-01-20' };
    await sub.applyPaymentTerms({
      customer: { id: 9 } as any,
      saleInvoiceDTO: dto,
    });
    expect(dto.dueDate).toBe('2026-01-20');
  });

  it('prefers the invoice term, then the company default', async () => {
    const sub = makeSubscriber(null, terms[4]);
    const dto: any = { invoiceDate: '2026-01-01', paymentTermId: 1 };
    await sub.applyPaymentTerms({
      customer: { id: 9 } as any,
      saleInvoiceDTO: dto,
    });
    expect(dto.dueDate).toBe('2026-01-01');

    const dto2: any = { invoiceDate: '2026-01-01' };
    await sub.applyPaymentTerms({
      customer: { id: 9 } as any,
      saleInvoiceDTO: dto2,
    });
    expect(dto2.dueDate).toBe('2026-03-02');
    expect(dto2.paymentTermId).toBe(4);
  });

  it('on edit, recomputes from the stored term when the date moves', async () => {
    const sub = makeSubscriber({ paymentTermId: 1 });
    const dto: any = { invoiceDate: '2026-05-01' };
    await sub.applyPaymentTerms({
      customer: { id: 9 } as any,
      saleInvoiceDTO: dto,
      oldSaleInvoice: {
        paymentTermId: 3,
        invoiceDate: '2026-01-02',
        dueDate: '2026-02-01',
      } as any,
    });
    expect(dto.dueDate).toBe('2026-05-31');
  });

  it('rejects an unknown invoice term', async () => {
    const sub = makeSubscriber(null);
    const dto: any = { invoiceDate: '2026-01-01', paymentTermId: 77 };
    await expect(
      sub.applyPaymentTerms({
        customer: { id: 9 } as any,
        saleInvoiceDTO: dto,
      }),
    ).rejects.toMatchObject({ errorType: 'PAYMENT_TERM_NOT_FOUND' });
  });
});

describe('ObCustomersSubscriber listeners', () => {
  // The event loader swallows listener errors unless suppressErrors is false;
  // a swallowed rule error lets the write through (or ends in a DB 500).
  it.each(['applyPaymentTerms', 'preventDeletingParent'])(
    '%s propagates its errors',
    (method) => {
      const meta = Reflect.getMetadata(
        EVENT_LISTENER_METADATA,
        ObCustomersSubscriber.prototype[method],
      );
      expect(meta?.[0]?.options?.suppressErrors).toBe(false);
    },
  );
});

describe('ObCustomersSubscriber edits and fallbacks', () => {
  const old = {
    paymentTermId: 3,
    invoiceDate: '2026-01-02',
    dueDate: '2026-02-20',
  } as any;

  it('keeps the due date on an edit that changes neither date nor term', async () => {
    const sub = makeSubscriber({ paymentTermId: 4 });
    const dto: any = { invoiceDate: '2026-01-02' };
    await sub.applyPaymentTerms({
      customer: { id: 9 } as any,
      saleInvoiceDTO: dto,
      oldSaleInvoice: old,
    });
    expect(dto).toMatchObject({ dueDate: '2026-02-20', paymentTermId: 3 });
  });

  it('null clears the term on edit', async () => {
    const sub = makeSubscriber(null);
    const dto: any = { invoiceDate: '2026-01-02', paymentTermId: null };
    await sub.applyPaymentTerms({
      customer: { id: 9 } as any,
      saleInvoiceDTO: dto,
      oldSaleInvoice: old,
    });
    expect(dto).toMatchObject({ dueDate: '2026-02-20', paymentTermId: null });
  });

  it('rejects an inactive term on a new invoice', async () => {
    const sub = makeSubscriber(null);
    await expect(
      sub.applyPaymentTerms({
        customer: { id: 9 } as any,
        saleInvoiceDTO: { invoiceDate: '2026-01-02', paymentTermId: 9 } as any,
      }),
    ).rejects.toMatchObject({ errorType: 'PAYMENT_TERM_INACTIVE' });
  });

  const unmigrated = () => {
    const sub = makeSubscriber(null);
    (sub as any).profiles.getProfileRow = jest.fn(async () => {
      throw noTable();
    });
    (sub as any).profiles.assertNoSubCustomers = jest.fn(async () => {
      throw noTable();
    });
    return sub;
  };

  it('without ob tables an invoice still saves the engine way', async () => {
    const dto: any = { invoiceDate: '2026-01-02', paymentTermId: null };
    await unmigrated().applyPaymentTerms({
      customer: { id: 9 } as any,
      saleInvoiceDTO: dto,
    });
    expect(dto.dueDate).toBe('2026-01-02');
    expect('paymentTermId' in dto).toBe(false);
  });

  it('without ob tables a requested term is refused, not dropped', async () => {
    await expect(
      unmigrated().applyPaymentTerms({
        customer: { id: 9 } as any,
        saleInvoiceDTO: { invoiceDate: '2026-01-02', paymentTermId: 3 } as any,
      }),
    ).rejects.toMatchObject({ errorType: 'PAYMENT_TERMS_UNAVAILABLE' });
  });

  it('without ob tables deleting a customer is not blocked', async () => {
    await expect(
      unmigrated().preventDeletingParent({ customerId: 1 } as any),
    ).resolves.toBeUndefined();
  });
});

describe('isMissingTableError', () => {
  const err = (code: string, sqlMessage: string) =>
    Object.assign(new Error(sqlMessage), { nativeError: { code, sqlMessage } });

  it('matches only a missing ob_ table', () => {
    expect(
      isMissingTableError(
        err(
          'ER_NO_SUCH_TABLE',
          "Table 'tenant.ob_payment_terms' doesn't exist",
        ),
      ),
    ).toBe(true);
    expect(
      isMissingTableError(
        err(
          'ER_NO_SUCH_TABLE',
          "Table 'tenant.OB_CUSTOMER_PROFILES' doesn't exist",
        ),
      ),
    ).toBe(true);
  });

  it('does not match other tables, unknown columns or other errors', () => {
    expect(
      isMissingTableError(
        err('ER_NO_SUCH_TABLE', "Table 'tenant.sales_invoices' doesn't exist"),
      ),
    ).toBe(false);
    expect(
      isMissingTableError(
        err('ER_BAD_FIELD_ERROR', "Unknown column 'ob_x.payment_term_id'"),
      ),
    ).toBe(false);
    expect(isMissingTableError(new Error('boom'))).toBe(false);
  });

  it('logs the fallback at error level', async () => {
    const sub = makeSubscriber(null);
    (sub as any).profiles.getProfileRow = jest.fn(async () => {
      throw noTable();
    });
    const error = jest.spyOn((sub as any).logger, 'error').mockImplementation();
    const warn = jest.spyOn((sub as any).logger, 'warn').mockImplementation();
    await sub.applyPaymentTerms({
      customer: { id: 9 } as any,
      saleInvoiceDTO: { invoiceDate: '2026-01-02' } as any,
    });
    expect(error).toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
