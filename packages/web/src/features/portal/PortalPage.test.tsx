import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/api/errors';
import { renderRoute } from '@/test/render-route';
import { PortalEstimatePage, PortalInvoicePage, PortalPage } from './PortalPage';
import type { PortalSummary } from './portal-model';

type Call = { method: string; path: string; body?: unknown };
const calls: Call[] = [];
let respond: (call: Call) => unknown;

vi.mock('@/data/engine/http', () => ({
  publicRequest: async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    return respond({ method, path, body });
  },
}));

const PORTAL: PortalSummary = {
  organization: { name: 'Sample Co', logoUri: null, address: null },
  customer: { name: 'A Customer' },
  currencyCode: 'USD',
  openBalance: 300,
  overdueBalance: 100,
  openInvoices: [
    {
      id: 11,
      invoiceNo: 'INV-11',
      invoiceDate: '2026-10-01',
      dueDate: '2026-10-31',
      total: 100,
      balanceDue: 100,
      status: 'overdue',
    },
  ],
  paidInvoices: [
    {
      id: 12,
      invoiceNo: 'INV-12',
      invoiceDate: '2026-06-01',
      dueDate: '2026-06-30',
      total: 50,
      balanceDue: 0,
      status: 'paid',
    },
  ],
  estimates: [
    {
      id: 21,
      estimateNumber: 'EST-21',
      estimateDate: '2026-12-01',
      expirationDate: '2026-12-31',
      total: 75,
      status: 'pending',
      canRespond: true,
    },
  ],
};

describe('<PortalPage />', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('shows the header and the tabs', async () => {
    const user = userEvent.setup();
    respond = () => PORTAL;
    renderRoute(() => <PortalPage />, { routePath: '/portal/$token', url: '/portal/ptok' });
    expect(await screen.findByRole('heading', { name: 'A Customer' })).toBeInTheDocument();
    expect(screen.getByText('$300.00')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'INV-11' })).toHaveAttribute('href', '/portal/ptok/invoices/11');
    expect(calls[0]!.path).toBe('/api/ob/public/portal/ptok');

    await user.click(screen.getByRole('tab', { name: 'Paid' }));
    expect(await screen.findByRole('link', { name: 'INV-12' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Estimates' }));
    expect(await screen.findByRole('link', { name: 'EST-21' })).toHaveAttribute(
      'href',
      '/portal/ptok/estimates/21',
    );
  });

  it('validates the statement range before offering the download', async () => {
    const user = userEvent.setup();
    respond = () => PORTAL;
    renderRoute(() => <PortalPage />, { routePath: '/portal/$token', url: '/portal/ptok' });
    await user.click(await screen.findByRole('tab', { name: 'Statements' }));
    const link = await screen.findByRole('link', { name: 'Download statement' });
    expect(link.getAttribute('href')).toMatch(
      /^\/api\/ob\/public\/portal\/ptok\/statement\/pdf\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/,
    );
    const from = screen.getByLabelText('From');
    await user.clear(from);
    await user.type(from, '2020-01-01');
    expect(screen.getByRole('alert')).toHaveTextContent('at most 24 months');
    expect(screen.queryByRole('link', { name: 'Download statement' })).not.toBeInTheDocument();
  });

  it('shows the friendly page for an expired link', async () => {
    respond = () => {
      throw new ApiError('expired', 410, ['PORTAL_LINK_EXPIRED']);
    };
    renderRoute(() => <PortalPage />, { routePath: '/portal/$token', url: '/portal/ptok' });
    expect(await screen.findByRole('alert')).toHaveTextContent('This link no longer works');
  });

  it('opens an invoice through the portal endpoints', async () => {
    respond = () => ({
      organization: PORTAL.organization,
      invoice: {
        invoiceNo: 'INV-11',
        invoiceDate: '2026-10-01',
        dueDate: '2026-10-31',
        customerName: 'A Customer',
        currencyCode: 'USD',
        lines: [],
        subtotal: 100,
        discount: null,
        tax: null,
        total: 100,
        amountPaid: 0,
        balanceDue: 100,
        status: 'overdue',
        customerMessage: null,
      },
      payment: { payable: false, reason: 'no_provider', methods: [], allowPartial: false, provider: null },
    });
    renderRoute(() => <PortalInvoicePage />, {
      routePath: '/portal/$token/invoices/$invoiceId',
      url: '/portal/ptok/invoices/11',
    });
    expect(await screen.findByRole('heading', { name: 'Invoice INV-11' })).toBeInTheDocument();
    expect(calls[0]!.path).toBe('/api/ob/public/portal/ptok/invoices/11');
    expect(screen.getByRole('link', { name: 'Download PDF' })).toHaveAttribute(
      'href',
      '/api/ob/public/portal/ptok/invoices/11/pdf',
    );
    expect(screen.getByRole('link', { name: '‹ Back to your account' })).toHaveAttribute(
      'href',
      '/portal/ptok',
    );
  });

  it('accepts an estimate through the portal endpoints', async () => {
    const user = userEvent.setup();
    respond = ({ method }) =>
      method === 'POST'
        ? {}
        : {
            companyName: 'Sample Co',
            customerName: 'A Customer',
            estimateNumber: 'EST-21',
            estimateDate: '2026-12-01',
            expirationDate: '2026-12-31',
            message: null,
            currencyCode: 'USD',
            subtotal: 75,
            discountAmount: null,
            adjustment: null,
            total: 75,
            status: 'pending',
            acceptedBy: null,
            canRespond: true,
            lines: [],
          };
    renderRoute(() => <PortalEstimatePage />, {
      routePath: '/portal/$token/estimates/$estimateId',
      url: '/portal/ptok/estimates/21',
    });
    await user.type(await screen.findByLabelText('Your name'), 'Pat');
    await user.click(screen.getByRole('button', { name: 'Accept estimate' }));
    await vi.waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/api/ob/public/portal/ptok/estimates/21/accept',
        body: { name: 'Pat' },
      }),
    );
  });
});
