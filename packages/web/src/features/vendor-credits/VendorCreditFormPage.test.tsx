import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/api/errors';
import type { VendorCredit } from '@/data/vendor-credits';
import type * as Permissions from '@/lib/permissions';
import type * as VendorCredits from '@/data/vendor-credits';
import { renderRoute } from '@/test/render-route';
import { VendorCreditNewPage, VendorCreditViewPage } from './VendorCreditFormPage';

const source = {
  vendorCredit: vi.fn(),
  createVendorCredit: vi.fn(),
  voidVendorCredit: vi.fn(),
  applications: vi.fn(),
  refunds: vi.fn(),
  applyToBills: vi.fn(),
  removeApplication: vi.fn(),
  recordRefund: vi.fn(),
  voidRefund: vi.fn(),
};
let keySeq = 0;
vi.mock('@/data/sales-forms', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  newIdempotencyKey: () => `key-${++keySeq}`,
}));
vi.mock('@/data/vendor-credits', async (importOriginal) => {
  const real = await importOriginal<typeof VendorCredits>();
  return {
    ...real,
    vcs: () => source,
    vcq: {
      ...real.vcq,
      one: (id: string) => ({ queryKey: ['vc', id], queryFn: () => source.vendorCredit(id) }),
      applications: (id: string) => ({ queryKey: ['vca', id], queryFn: () => source.applications(id) }),
      refunds: (id: string) => ({ queryKey: ['vcr', id], queryFn: () => source.refunds(id) }),
    },
  };
});

vi.mock('@/data/queries', () => ({
  q: {
    vendors: () => ({
      queryKey: ['vendors'],
      queryFn: async () => [
        { id: 'v1', displayName: 'Harbor Paper', company: '', active: true, mailingAddress: '1 Pier Rd' },
      ],
    }),
    purchaseProducts: () => ({ queryKey: ['pp'], queryFn: async () => [] }),
    accounts: () => ({
      queryKey: ['acc'],
      queryFn: async () => [
        { id: 'sup', name: 'Supplies', accountType: 'expense', active: true, balance: 0, parentId: null },
        { id: 'chk', name: 'Checking', accountType: 'bank', active: true, balance: 0, parentId: null },
      ],
    }),
    depositAccounts: () => ({ queryKey: ['dep'], queryFn: async () => [] }),
    openBills: () => ({ queryKey: ['open'], queryFn: async () => [] }),
    billableSettings: () => ({ queryKey: ['billable'], queryFn: async () => ({ enabled: false }) }),
    customers: () => ({ queryKey: ['customers'], queryFn: async () => [] }),
    dimensions: () => ({
      queryKey: ['dims'],
      queryFn: async () => ({
        classes: { enabled: false, categoryId: null, perTransaction: false, options: [] },
        locations: { enabled: false, categoryId: null, label: 'Location', options: [] },
      }),
    }),
  },
}));

vi.mock('@/lib/permissions', async (importOriginal) => ({
  ...(await importOriginal<typeof Permissions>()),
  useCan: () => () => true,
}));

const saved: VendorCredit = {
  id: '5',
  number: 'VC-00005',
  refNo: 'R-1',
  date: '2026-12-14',
  vendorId: 'v1',
  vendorName: 'Harbor Paper',
  total: 5_000,
  remaining: 2_000,
  voided: false,
  memo: '',
  locationId: null,
  categoryLines: [{ accountId: 'sup', description: 'Supplies', amount: 5_000, classId: null }],
  itemLines: [],
};

describe('<VendorCreditFormPage />', () => {
  beforeEach(() => {
    Object.values(source).forEach((f) => f.mockReset());
    keySeq = 0;
  });

  it('saves a new vendor credit with one idempotency key per Save click', async () => {
    source.createVendorCredit
      .mockRejectedValueOnce(new ApiError('Network down', 503))
      .mockResolvedValueOnce({ id: '6', number: 'VC-00006' });
    const user = userEvent.setup();
    renderRoute(() => <VendorCreditNewPage />, {
      routePath: '/vendor-credits/new',
      url: '/vendor-credits/new?vendorId=v1',
    });
    const category = await screen.findByRole('combobox', { name: 'Category, line 1' });
    await user.click(category);
    await user.type(category, 'Supp');
    await user.click(await screen.findByRole('option', { name: /Supplies/ }));
    await user.type(screen.getByLabelText('Amount, line 1'), '50');
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    expect(await screen.findByText('Network down')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(source.createVendorCredit).toHaveBeenCalledTimes(2));
    expect(source.createVendorCredit.mock.calls.map((c) => c[1])).toEqual(['key-1', 'key-2']);
    expect(source.createVendorCredit.mock.calls[0]![0]).toMatchObject({
      vendorId: 'v1',
      categoryLines: [{ accountId: 'sup', amount: 5_000 }],
    });
  });

  it('offers to show where the credit is used when the engine refuses the void', async () => {
    source.vendorCredit.mockResolvedValue(saved);
    source.applications.mockResolvedValue([{ id: '4', billId: '11', billNo: 'B-11', amount: 3_000 }]);
    source.refunds.mockResolvedValue([]);
    source.voidVendorCredit.mockRejectedValue(
      new ApiError('The vendor credit is refunded or applied to bills. Remove those first.', 400, [
        'DOCUMENT_HAS_DEPENDANTS',
      ]),
    );
    source.removeApplication.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderRoute(() => <VendorCreditViewPage />, {
      routePath: '/vendor-credits/$id',
      url: '/vendor-credits/5',
    });
    expect(
      await screen.findByText('To change a saved vendor credit, void it and enter it again.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /More/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Void' }));
    await user.click(screen.getByRole('button', { name: 'Void vendor credit' }));
    expect(await screen.findByText(/Remove those first/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show where it’s used' }));
    await user.click(await screen.findByRole('button', { name: 'Remove credit from bill B-11' }));
    await waitFor(() => expect(source.removeApplication).toHaveBeenCalledWith('4'));
  });
});
