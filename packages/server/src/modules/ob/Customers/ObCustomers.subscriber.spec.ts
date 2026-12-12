import { EVENT_LISTENER_METADATA } from '@nestjs/event-emitter/dist/constants';
import { ObCustomersSubscriber } from './ObCustomers.subscriber';

const terms: Record<number, any> = {
  1: { id: 1, type: 'days', dueDays: 0 },
  3: { id: 3, type: 'days', dueDays: 30 },
  4: { id: 4, type: 'days', dueDays: 60 },
};

const makeSubscriber = (profile: any, defaultTerm: any = null) => {
  const paymentTerms = {
    getTerm: jest.fn(async (id: number) => {
      if (!terms[id]) throw new Error('not found');
      return terms[id];
    }),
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
      oldSaleInvoice: { paymentTermId: 3, dueDate: '2026-02-01' } as any,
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
