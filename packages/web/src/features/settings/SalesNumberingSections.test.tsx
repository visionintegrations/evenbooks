import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { mockSource, resetMockState } from '@/mocks/api';
import { SalesMessagesSection, SalesNumberingSection } from './SalesNumberingSections';
import { SettingsEditProvider } from './SettingsSection';

// The Radix checkbox measures itself inside a form with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function Sections() {
  const prefs = useQuery(q.preferences());
  if (!prefs.data) return <p>Loading</p>;
  return (
    <>
      <SalesNumberingSection p={prefs.data} />
      <SalesMessagesSection p={prefs.data} />
    </>
  );
}

function renderSections() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <SettingsEditProvider>
          <Sections />
        </SettingsEditProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const region = (name: string) => screen.getByRole('region', { name });

describe('Settings → Sales numbering and messages (G39) on sample data', () => {
  beforeEach(() => resetMockState());

  it('turns on numbering for estimates with a prefix, and custom numbers for invoices', async () => {
    const user = userEvent.setup();
    renderSections();
    const numbers = await screen.findByRole('region', { name: 'Custom transaction numbers' });
    // Sample data starts estimates, sales receipts and credit memos on custom numbers.
    expect(await within(numbers).findByText('On (you enter each estimate number)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit Custom transaction numbers' }));
    expect(screen.queryByLabelText('Next credit memo no.')).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Custom estimate numbers' }));
    const prefix = screen.getByLabelText('Estimate no. prefix');
    expect(prefix).toHaveValue('EST-');
    await user.clear(prefix);
    await user.type(prefix, 'Q-');
    const next = screen.getByLabelText('Next estimate no.');
    await user.clear(next);
    await user.type(next, '100');
    await user.click(screen.getByRole('checkbox', { name: 'Custom invoice numbers' }));
    expect(screen.queryByLabelText('Next invoice no.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect(await mockSource.preferences()).toMatchObject({
        estimateAutoNumber: true,
        estimatePrefix: 'Q-',
        estimateNextNumber: '100',
        invoiceAutoNumber: false,
        // Untouched forms keep their settings.
        receiptAutoNumber: false,
        creditMemoAutoNumber: false,
      }),
    );
    expect(await within(numbers).findByText('Off (next estimate no. Q-100)')).toBeInTheDocument();
    expect(within(numbers).getByText('On (you enter each invoice number)')).toBeInTheDocument();
    expect(within(numbers).getByText('On (you enter each credit memo number)')).toBeInTheDocument();
  });

  it('refuses a next number that is not digits, on the form it belongs to', async () => {
    const user = userEvent.setup();
    renderSections();
    await user.click(await screen.findByRole('button', { name: 'Edit Custom transaction numbers' }));
    await user.click(screen.getByRole('checkbox', { name: 'Custom sales receipt numbers' }));
    const next = screen.getByLabelText('Next sales receipt no.');
    await user.clear(next);
    await user.type(next, 'A1');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Next sales receipt no.')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Next sales receipt no.')).toHaveAccessibleDescription(/.+/);
    expect((await mockSource.preferences()).receiptAutoNumber).toBe(false);
  });

  it('saves default messages and terms for each sales form', async () => {
    const user = userEvent.setup();
    renderSections();
    await user.click(await screen.findByRole('button', { name: 'Edit Messages' }));
    await user.type(screen.getByLabelText('Default message shown on estimate'), 'Prices hold for 30 days.');
    await user.type(
      screen.getByLabelText('Default message shown on sales receipt'),
      'Paid in full, thank you.',
    );
    await user.type(
      screen.getByLabelText('Terms and conditions on credit memo'),
      'Credit has no cash value.',
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect(await mockSource.preferences()).toMatchObject({
        estimateMessage: 'Prices hold for 30 days.',
        receiptMessage: 'Paid in full, thank you.',
        creditMemoTermsAndConditions: 'Credit has no cash value.',
        invoiceMessage: 'Thank you for your business.',
      }),
    );
    const messages = region('Messages');
    expect(await within(messages).findByText('Prices hold for 30 days.')).toBeInTheDocument();
    expect(within(messages).getByText('Credit has no cash value.')).toBeInTheDocument();
  });
});
