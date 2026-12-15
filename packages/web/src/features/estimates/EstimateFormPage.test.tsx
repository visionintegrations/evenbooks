import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EstimateInput, SavedEstimate } from '@/data/sales-docs';
import { renderRoute } from '@/test/render-route';
import type * as EstimateSchema from './estimate-schema';
import { EstimateFormPage } from './EstimateFormPage';

/** Settings → Sales (G39); tests change it before rendering. */
const prefs = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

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
    preferences: () => ({ queryKey: ['settings', 'preferences'], queryFn: async () => ({ ...prefs.value }) }),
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
    prefs.value = {};
  });

  it('G39: a new estimate starts with the next estimate number and default message from Settings', async () => {
    prefs.value = {
      estimateAutoNumber: true,
      estimatePrefix: 'EST-',
      estimateNextNumber: '00004',
      estimateMessage: 'Prices good for 30 days.',
    };
    saveEstimate.mockResolvedValue({ id: '12', estimateNo: 'EST-00004' });
    const user = userEvent.setup();
    renderRoute(() => <EstimateFormPage />, { routePath: '/estimates/new' });
    expect(await screen.findByLabelText('Estimate no.')).toHaveValue('EST-00004');
    expect(screen.getByLabelText('Message displayed on estimate')).toHaveValue('Prices good for 30 days.');
    // Save and new: the blank form shows the number the engine moved on to.
    prefs.value = { ...prefs.value, estimateNextNumber: '00005' };
    await user.click(screen.getByRole('button', { name: 'More save options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Save and new' }));
    await waitFor(() => expect(saveEstimate).toHaveBeenCalledTimes(1));
    expect(saveEstimate.mock.calls[0]![1]).toMatchObject({
      estimateNo: 'EST-00004',
      message: 'Prices good for 30 days.',
    });
    await waitFor(() => expect(screen.getByLabelText('Estimate no.')).toHaveValue('EST-00005'));
  });

  it('G39: with custom estimate numbers the number starts blank', async () => {
    prefs.value = { estimateAutoNumber: false, estimatePrefix: 'EST-', estimateNextNumber: '00004' };
    renderRoute(() => <EstimateFormPage />, { routePath: '/estimates/new' });
    expect(await screen.findByLabelText('Estimate no.')).toHaveValue('');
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
