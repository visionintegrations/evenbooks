import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ToastProvider } from '@/components/ui/toast';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { VendorFormSheet } from '@/features/vendors/VendorFormSheet';
import { Vendor1099Page } from './Vendor1099Page';
import { Vendor1099ReportPage } from './Vendor1099ReportPage';

function wrap(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>,
  );
}

describe('vendor form 1099 fields', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  it('shows a saved business ID masked, with Replace, and the 1099 flag', async () => {
    const vendor = await mockSource.vendor('v02');
    wrap(<VendorFormSheet open onOpenChange={() => {}} vendor={vendor} />);
    expect(await screen.findByTestId('tax-id-masked')).toHaveTextContent('***-**-4321');
    expect(screen.getByRole('button', { name: 'Replace' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Track payments for 1099' })).toHaveAttribute(
      'data-state',
      'checked',
    );
    expect(screen.queryByText(/4321.*4321/)).toBeNull();
  });

  it('saves a replaced ID and the flag after the vendor', async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(mockSource, 'saveVendorTaxProfile');
    const vendor = await mockSource.vendor('v02');
    wrap(<VendorFormSheet open onOpenChange={() => {}} vendor={vendor} />);
    await user.click(await screen.findByRole('button', { name: 'Replace' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tax ID type' }), 'ein');
    await user.type(screen.getByLabelText('Business ID no.'), '12-3456789');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith('v02', { track1099: true, taxIdType: 'ein', taxId: '12-3456789' }),
    );
  });

  it('refuses a business ID that is not 9 digits before saving anything', async () => {
    const user = userEvent.setup();
    const saveVendor = vi.spyOn(mockSource, 'saveVendor');
    const vendor = await mockSource.vendor('v01');
    wrap(<VendorFormSheet open onOpenChange={() => {}} vendor={vendor} />);
    await waitFor(() => expect(screen.getByLabelText('Business ID no.')).toBeEnabled());
    await user.type(screen.getByLabelText('Business ID no.'), '1234');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter 9 digits (dashes are fine).')).toBeInTheDocument();
    expect(saveVendor).not.toHaveBeenCalled();
  });

  it('asks for the tax ID type before saving a new ID', async () => {
    const user = userEvent.setup();
    const saveVendor = vi.spyOn(mockSource, 'saveVendor');
    const vendor = await mockSource.vendor('v01');
    wrap(<VendorFormSheet open onOpenChange={() => {}} vendor={vendor} />);
    await waitFor(() => expect(screen.getByLabelText('Business ID no.')).toBeEnabled());
    await user.type(screen.getByLabelText('Business ID no.'), '12-3456789');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Choose the tax ID type (EIN or SSN).')).toBeInTheDocument();
    expect(saveVendor).not.toHaveBeenCalled();
  });

  it('turns tracking on for a vendor without sending a tax ID', async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(mockSource, 'saveVendorTaxProfile');
    const vendor = await mockSource.vendor('v01');
    wrap(<VendorFormSheet open onOpenChange={() => {}} vendor={vendor} />);
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Track payments for 1099' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('checkbox', { name: 'Track payments for 1099' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('v01', { track1099: true }));
  });

  it('explains that IDs cannot be stored when the server has no key', async () => {
    vi.spyOn(mockSource, 'vendorTaxProfile').mockResolvedValue({
      vendorId: 'v01',
      track1099: false,
      taxIdType: null,
      taxIdMasked: null,
      hasTaxId: false,
      encryptionAvailable: false,
    });
    const vendor = await mockSource.vendor('v01');
    wrap(<VendorFormSheet open onOpenChange={() => {}} vendor={vendor} />);
    expect(await screen.findByText(/can’t be stored until the server administrator/)).toBeInTheDocument();
    expect(screen.getByLabelText('Business ID no.')).toBeDisabled();
  });

  it('keeps the placeholders disabled when the engine has no 1099 module', async () => {
    vi.spyOn(mockSource, 'taxFormBoxes').mockResolvedValue(null);
    const vendor = await mockSource.vendor('v01');
    wrap(<VendorFormSheet open onOpenChange={() => {}} vendor={vendor} />);
    await waitFor(() => expect(screen.getByLabelText('Business ID no.')).toBeDisabled());
    expect(screen.getByRole('checkbox', { name: 'Track payments for 1099' })).toBeDisabled();
  });
});

describe('<Vendor1099Page /> account-to-box mapping', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  it('lists only expense accounts with their saved box and saves the whole map', async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(mockSource, 'saveTaxFormAccountBoxes');
    renderRoute(Vendor1099Page, { routePath: '/1099' });
    await user.click(await screen.findByRole('button', { name: '2. Accounts and boxes' }));
    const table = await screen.findByRole('table', { name: 'Expense accounts' });
    expect(within(table).getByText('6100 Rent')).toBeInTheDocument();
    expect(within(table).queryByText(/Business Checking/)).toBeNull();
    expect(within(table).queryByText(/Company Card/)).toBeNull();
    const rent = within(table).getByRole('combobox', { name: 'Box for Rent' });
    await waitFor(() => expect(rent).toHaveValue('MISC-1'));
    await user.selectOptions(
      within(table).getByRole('combobox', { name: 'Box for Office supplies' }),
      'NEC-1',
    );
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0]![0]).toEqual(
      expect.arrayContaining([
        { accountId: 'exp1', box: 'MISC-1' },
        { accountId: 'exp2', box: 'NEC-1' },
        { accountId: 'exp5', box: 'NEC-1' },
      ]),
    );
    expect(await screen.findByRole('region', { name: 'Review vendors' })).toBeInTheDocument();
  });

  it('shows the year thresholds from the server', async () => {
    const user = userEvent.setup();
    renderRoute(Vendor1099Page, { routePath: '/1099' });
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Tax year' }), '2026');
    const list = await screen.findByRole('list', { name: 'Thresholds' });
    await waitFor(() =>
      expect(within(list).getByText(/Nonemployee compensation/).parentElement).toHaveTextContent('$2,000.00'),
    );
  });
});

describe('1099 reports', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  it('summary shows tracked vendors by box, flags a missing tax ID, and hides vendors below the threshold', async () => {
    const user = userEvent.setup();
    renderRoute(() => <Vendor1099ReportPage reportKey="vendor-1099-summary" />);
    await user.selectOptions(await screen.findByLabelText('Tax year'), '2026');
    const table = await screen.findByRole('table', { name: '1099 summary' });
    expect(within(table).getByText('Bright Spark Electric')).toBeInTheDocument();
    // 1,450 + 1,200 NEC (the card payment is left out).
    expect(within(table).getAllByText('$2,650.00').length).toBeGreaterThan(0);
    expect(within(table).queryByText('Prairie Paper Goods')).toBeNull();

    await user.selectOptions(screen.getByLabelText('Vendors'), 'all');
    const all = await screen.findByRole('table', { name: '1099 summary' });
    await waitFor(() => expect(within(all).getByText('Prairie Paper Goods')).toBeInTheDocument());
    expect(within(all).getByText('Missing')).toBeInTheDocument();
  });

  it('detail lists counted payments and the left-out card payment with its reason', async () => {
    renderRoute(() => <Vendor1099ReportPage reportKey="vendor-1099" />);
    const counted = await screen.findByRole('table', { name: 'Payments that count' });
    expect(within(counted).getByText('BP-31')).toBeInTheDocument();
    const left = screen.getByRole('table', { name: 'Payments left out' });
    expect(within(left).getByText('CC-77')).toBeInTheDocument();
    expect(within(left).getByText(/Paid by credit card/)).toBeInTheDocument();
  });
});
