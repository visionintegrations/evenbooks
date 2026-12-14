import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import type * as Permissions from '@/lib/permissions';
import { CustomFieldsPage } from './CustomFieldsPage';

// Radix checkboxes measure with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// A role that may view preferences but not manage custom fields.
vi.mock('@/lib/permissions', async (importOriginal) => ({
  ...(await importOriginal<typeof Permissions>()),
  useCan: () => (subject: string, action: string) => subject === 'Preferences' && action === 'View',
}));

describe('Custom fields page without manage-custom-fields', () => {
  it('lists the fields but hides Add, Edit and Make inactive', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <CustomFieldsPage />
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Crew lead')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add field' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make inactive' })).not.toBeInTheDocument();
  });
});
