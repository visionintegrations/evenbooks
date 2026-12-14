import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/api/errors';
import { renderRoute } from '@/test/render-route';
import { TestCheckoutPage, validPartialAmount } from './TestCheckoutPage';

type Call = { method: string; path: string; body?: unknown };
const calls: Call[] = [];
let respond: (call: Call) => unknown;

vi.mock('@/data/engine/http', () => ({
  publicRequest: async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    return respond({ method, path, body });
  },
}));

const CHECKOUT = {
  providerRef: 'tp_ref1',
  status: 'pending',
  amount: 200,
  currencyCode: 'USD',
  method: 'card',
  invoiceNo: 'INV-9',
  organizationName: 'Sample Co',
};

const renderPage = () =>
  renderRoute(() => <TestCheckoutPage />, { routePath: '/pay/test/$providerRef', url: '/pay/test/tp_ref1' });

describe('<TestCheckoutPage />', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('approves the checkout through the server', async () => {
    const user = userEvent.setup();
    let approved = false;
    respond = ({ method }) => {
      if (method === 'POST') {
        approved = true;
        return { status: 'succeeded', amount: 200, result: 'posted', paymentReceivedId: 5 };
      }
      return approved ? { ...CHECKOUT, status: 'succeeded' } : CHECKOUT;
    };
    renderPage();
    expect(await screen.findByText('Pay invoice INV-9')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/approved/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')).toEqual({
      method: 'POST',
      path: '/api/ob/payments/test-checkout/tp_ref1/approve',
      body: {},
    });
  });

  it('declines the checkout', async () => {
    const user = userEvent.setup();
    respond = ({ method }) =>
      method === 'POST'
        ? { status: 'failed', amount: 200, result: 'ignored', paymentReceivedId: null }
        : CHECKOUT;
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Decline' }));
    expect(await screen.findByText(/declined/)).toBeInTheDocument();
  });

  it('approves a different amount and validates it first', async () => {
    const user = userEvent.setup();
    respond = ({ method }) =>
      method === 'POST'
        ? { status: 'succeeded', amount: 50, result: 'flagged', paymentReceivedId: 6 }
        : CHECKOUT;
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Approve this amount' }));
    expect(screen.getByText(/greater than zero/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Different amount'), '50');
    await user.click(screen.getByRole('button', { name: 'Approve this amount' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ amount: '50' });
    expect(await screen.findByText(/flagged for review/)).toBeInTheDocument();
  });

  it('explains an unknown checkout', async () => {
    respond = () => {
      throw new ApiError('Checkout not found.', 404, ['PAYMENT_INTENT_NOT_FOUND']);
    };
    renderPage();
    expect(await screen.findByText('Checkout unavailable')).toBeInTheDocument();
  });

  it('validates partial amounts', () => {
    expect(validPartialAmount('50')).toBe(true);
    expect(validPartialAmount('50.25')).toBe(true);
    expect(validPartialAmount('0')).toBe(false);
    expect(validPartialAmount('1.234')).toBe(false);
    expect(validPartialAmount('abc')).toBe(false);
  });
});
