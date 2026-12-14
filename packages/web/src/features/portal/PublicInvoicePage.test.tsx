import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/api/errors';
import { renderRoute } from '@/test/render-route';
import { PublicInvoicePage } from './PublicInvoicePage';
import type { PublicInvoice } from './portal-model';

type Call = { method: string; path: string; body?: unknown };
const calls: Call[] = [];
let respond: (call: Call) => unknown;

// A plain async wrapper (not a vi.fn) so a thrown ApiError is just a rejected promise the page handles.
vi.mock('@/data/engine/http', () => ({
  publicRequest: async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    return respond({ method, path, body });
  },
}));

const INVOICE: PublicInvoice = {
  organization: { name: 'Sample Co', logoUri: null, address: '1 Main St, Springfield' },
  invoice: {
    invoiceNo: 'INV-1001',
    invoiceDate: '2026-12-01',
    dueDate: '2026-12-31',
    customerName: 'A Customer',
    currencyCode: 'USD',
    lines: [{ description: 'December', itemName: 'Consulting', quantity: 2, rate: 100, amount: 200 }],
    subtotal: 200,
    discount: 0,
    tax: 0,
    total: 200,
    amountPaid: 0,
    balanceDue: 200,
    status: 'open',
    customerMessage: null,
  },
  payment: {
    payable: true,
    reason: null,
    methods: ['card', 'bank'],
    allowPartial: true,
    provider: { id: 'test', label: 'Test' },
  },
};

const renderPage = (url = '/invoice/tok1') =>
  renderRoute(() => <PublicInvoicePage />, { routePath: '/invoice/$token', url });

describe('<PublicInvoicePage />', () => {
  const assign = vi.fn();
  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal('location', { ...window.location, assign, origin: 'http://localhost' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    assign.mockReset();
    document.head.querySelectorAll('meta[name="robots"]').forEach((m) => m.remove());
  });

  it('shows the invoice, a PDF link and noindex', async () => {
    respond = () => INVOICE;
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Invoice INV-1001' })).toBeInTheDocument();
    expect(screen.getByText('Sample Co')).toBeInTheDocument();
    expect(screen.getAllByText('$200.00').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Download PDF' })).toHaveAttribute(
      'href',
      '/api/ob/public/invoices/tok1/pdf',
    );
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  });

  it('validates the amount, then pays and goes to checkout', async () => {
    const user = userEvent.setup();
    respond = ({ method }) =>
      method === 'POST' ? { redirectUrl: '/pay/test/ref-1', publicRef: 'pr_1' } : INVOICE;
    renderPage();
    const amount = await screen.findByLabelText('Amount (USD)');
    expect(amount).toHaveValue('200.00');
    await user.clear(amount);
    await user.type(amount, '250');
    await user.click(screen.getByRole('button', { name: 'Pay now' }));
    expect(screen.getByRole('alert')).toHaveTextContent('more than the balance');
    await user.clear(amount);
    await user.type(amount, '75.5');
    await user.click(screen.getByLabelText('Bank transfer'));
    await user.type(screen.getByLabelText('Your name (optional)'), 'Pat');
    await user.click(screen.getByRole('button', { name: 'Pay now' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/pay/test/ref-1'));
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/api/ob/public/invoices/tok1/pay',
      body: { amount: '75.50', method: 'bank', payerName: 'Pat' },
    });
  });

  it('locks the amount when partial payments are off', async () => {
    respond = () => ({ ...INVOICE, payment: { ...INVOICE.payment, allowPartial: false, methods: ['card'] } });
    renderPage();
    expect(await screen.findByLabelText('Amount (USD)')).toHaveAttribute('readonly');
    expect(screen.queryByLabelText('Bank transfer')).not.toBeInTheDocument();
  });

  it('hides Pay when the invoice is not payable', async () => {
    respond = () => ({
      ...INVOICE,
      invoice: { ...INVOICE.invoice, status: 'paid', balanceDue: 0, amountPaid: 200 },
      payment: { ...INVOICE.payment, payable: false },
    });
    renderPage();
    expect(await screen.findByText('This invoice is paid. Thank you.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pay now' })).not.toBeInTheDocument();
  });

  it('shows the payment result after returning from checkout', async () => {
    respond = ({ path }) =>
      path.startsWith('/api/ob/public/payments/')
        ? { status: 'succeeded', amount: 200, currencyCode: 'USD' }
        : INVOICE;
    renderPage('/invoice/tok1?payment=pr_9');
    expect(await screen.findByText('Payment received, thank you.')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/ob/public/payments/pr_9')).toBe(true);
  });

  it('says when the payment failed', async () => {
    respond = ({ path }) =>
      path.startsWith('/api/ob/public/payments/')
        ? { status: 'failed', amount: 200, currencyCode: 'USD' }
        : INVOICE;
    renderPage('/invoice/tok1?payment=pr_9');
    expect(await screen.findByText('The payment did not go through.')).toBeInTheDocument();
  });

  it.each([404, 410])('shows the friendly page for a %i', async (status) => {
    respond = () => {
      throw new ApiError('gone', status);
    };
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('This link no longer works');
  });
});
