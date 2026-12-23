import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { customFieldsSample } from '@/features/custom-fields/mocks';
import type { VendorInput } from '@/data/types';
import { VendorFormSheet } from './VendorFormSheet';

// Radix measures popovers with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const saveVendor = vi.fn<(id: string | null, input: VendorInput) => Promise<{ id: string }>>();

vi.mock('@/data/source', async () => {
  const { mockSource } = await import('@/mocks/api');
  return {
    isSampleData: () => true,
    ds: () => ({
      ...mockSource,
      saveVendor: (id: string | null, input: VendorInput) => saveVendor(id, input),
    }),
  };
});

function renderSheet(onOpenChange: (open: boolean) => void) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <VendorFormSheet open onOpenChange={onOpenChange} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('<VendorFormSheet /> custom fields', () => {
  beforeAll(async () => {
    await customFieldsSample.create({
      name: 'Vendor code',
      dataType: 'number',
      options: [],
      targets: [{ entityType: 'Vendor', printOnForm: false }],
    });
  });
  beforeEach(() => {
    saveVendor.mockReset();
    vi.restoreAllMocks();
  });

  it('stays open on the saved vendor with the typed values when the custom field save fails', async () => {
    saveVendor.mockResolvedValue({ id: '501' });
    vi.spyOn(customFieldsSample, 'putValues').mockRejectedValueOnce(new Error('Server down'));
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderSheet(onOpenChange);
    await user.type(screen.getByLabelText(/Vendor display name/), 'Acme Supply');
    await user.type(await screen.findByLabelText('Vendor code'), '42');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Custom fields were not saved: Server down');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText('Vendor code')).toHaveValue('42');

    // Saving again updates the vendor just created instead of creating a second one.
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(saveVendor).toHaveBeenCalledTimes(2);
    expect(saveVendor.mock.calls[1]![0]).toBe('501');
  });

  it('refuses an invalid custom field value before saving the vendor', async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderSheet(onOpenChange);
    await user.type(screen.getByLabelText(/Vendor display name/), 'Acme Supply');
    await user.type(await screen.findByLabelText('Vendor code'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/Vendor code: Enter a number/)).toBeInTheDocument();
    expect(saveVendor).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
