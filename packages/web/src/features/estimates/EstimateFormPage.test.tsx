import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EstimateInput, SavedEstimate } from '@/data/sales-docs';
import { renderRoute } from '@/test/render-route';
import type * as EstimateSchema from './estimate-schema';
import { EstimateFormPage } from './EstimateFormPage';

const saveEstimate = vi.fn<(id: string | null, input: EstimateInput) => Promise<SavedEstimate>>();

vi.mock('@/data/sales-docs', () => ({
  sds: () => ({
    saveEstimate: async (id: string | null, input: EstimateInput) => saveEstimate(id, input),
  }),
}));

vi.mock('@/data/queries', () => ({
  q: {
    customers: () => ({ queryKey: ['customers'], queryFn: async () => [] }),
    products: () => ({ queryKey: ['products'], queryFn: async () => [] }),
    taxRates: () => ({ queryKey: ['taxRates'], queryFn: async () => [] }),
  },
}));

// Validation is covered by estimate-schema tests; here every submit is valid.
vi.mock('./estimate-schema', async (importOriginal) => ({
  ...(await importOriginal<typeof EstimateSchema>()),
  estimateResolver: async (values: unknown) => ({ values, errors: {} }),
}));

describe('<EstimateFormPage />', () => {
  beforeEach(() => {
    saveEstimate.mockReset();
  });

  it('leaves "new" for the saved estimate when only the memo fails, so Save cannot duplicate it', async () => {
    saveEstimate.mockResolvedValue({ id: '12', estimateNo: 'E-12', memoError: 'Memo store down' });
    const user = userEvent.setup();
    const { router } = renderRoute(() => <EstimateFormPage />, { routePath: '/estimates/new' });
    await user.type(await screen.findByLabelText('Memo'), 'call first');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/estimates/12'));
    expect(saveEstimate).toHaveBeenCalledTimes(1);
    expect(saveEstimate.mock.calls[0]![0]).toBeNull();
    expect(saveEstimate.mock.calls[0]![1].memo).toBe('call first');
    expect(
      await screen.findByText('Estimate E-12 saved, but the memo could not be saved: Memo store down'),
    ).toBeInTheDocument();
  });

  it('caps the memo at the server limit of 4000 characters', async () => {
    renderRoute(() => <EstimateFormPage />, { routePath: '/estimates/new' });
    expect(await screen.findByLabelText('Memo')).toHaveAttribute('maxLength', '4000');
  });
});
