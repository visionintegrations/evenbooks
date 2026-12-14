import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { mockSource, resetMockState } from '@/mocks/api';
import { BillableSettingsSection } from './BillableSettingsSection';
import { SettingsEditProvider } from './SettingsSection';

// The Radix checkbox measures itself inside a form with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <SettingsEditProvider>
          <BillableSettingsSection />
        </SettingsEditProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('<BillableSettingsSection /> on sample data (M7-3b)', () => {
  beforeEach(() => resetMockState());

  it('turns billable expenses on with a default markup and income account', async () => {
    const user = userEvent.setup();
    renderSection();
    expect(await screen.findByText('Off')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit Billable expenses' }));
    await user.click(screen.getByRole('checkbox', { name: 'Bill expenses on to customers' }));
    const markup = screen.getByLabelText('Default markup %');
    await user.clear(markup);
    await user.type(markup, '12.5');
    await user.selectOptions(await screen.findByLabelText('Income account'), 'Event services');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect(await mockSource.billableSettings()).toEqual({
        enabled: true,
        defaultMarkupPercent: 12.5,
        incomeAccountId: 'inc1',
        markupAccountId: null,
      }),
    );
    expect(await screen.findByText('On')).toBeInTheDocument();
    expect(screen.getByText('12.5%')).toBeInTheDocument();
    expect(screen.getByText('Same as the income account')).toBeInTheDocument();
  });

  it('refuses a markup above 1000 %', async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(await screen.findByRole('button', { name: 'Edit Billable expenses' }));
    const markup = screen.getByLabelText('Default markup %');
    await user.clear(markup);
    await user.type(markup, '1500');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findAllByText('Enter a markup from 0 to 1000 %.')).not.toHaveLength(0);
    expect((await mockSource.billableSettings()).defaultMarkupPercent).toBe(0);
  });
});
