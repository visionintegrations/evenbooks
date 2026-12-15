import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type { BillPaymentDetail } from '@/data/types';
import { mockSource } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { BillPaymentFormPage } from './BillPaymentFormPage';

const detail: BillPaymentDetail = {
  id: 'bp1',
  paymentNo: 'BP-1',
  vendorId: 'v1',
  vendorName: 'Pine Ridge Supply',
  paymentDate: '2026-12-03',
  paymentAccountId: '',
  memo: '',
  amount: 5_000,
  entries: [{ billId: 'b1', amount: 5_000 }],
  bills: [
    { id: 'b1', billNo: 'B-1', billDate: '2026-11-20', dueDate: '2026-12-20', total: 9_000, balance: 9_000 },
  ],
  voided: false,
};

describe('<BillPaymentFormPage /> void status', () => {
  afterEach(() => vi.restoreAllMocks());

  it('opens read-only with a notice when the void status could not be checked', async () => {
    vi.spyOn(mockSource, 'billPayment').mockResolvedValue({ ...detail, voidUnknown: true });
    renderRoute(() => <BillPaymentFormPage />, {
      routePath: '/bill-payments/$id',
      url: '/bill-payments/bp1',
    });
    expect(
      await screen.findByText(/couldn’t check whether this bill payment was voided/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save and close' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /More/ })).not.toBeInTheDocument();
  });

  it('a payment with a known status stays editable', async () => {
    vi.spyOn(mockSource, 'billPayment').mockResolvedValue(detail);
    renderRoute(() => <BillPaymentFormPage />, {
      routePath: '/bill-payments/$id',
      url: '/bill-payments/bp1',
    });
    expect(await screen.findByRole('button', { name: 'Save and close' })).toBeInTheDocument();
  });
});
