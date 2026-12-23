import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, queryOptions } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import type { Account } from '@/data/types';
import type { PaymentSettings, PaymentSettingsInput } from '@/data/online-payments';
import {
  depositChoices,
  linkDaysError,
  PaymentsSettingsPanel,
  providerLabel,
} from './PaymentsSettingsSection';

const saved: PaymentSettingsInput[] = [];
let sample = false;
const SETTINGS: PaymentSettings = {
  providers: [
    { id: 'test', label: 'Test provider', enabled: true, methods: ['card', 'bank'] },
    { id: 'stripe', label: 'Stripe', enabled: false, methods: ['card'] },
  ],
  provider: 'test',
  enabled: true,
  depositAccountId: '7',
  depositAccountName: 'Undeposited Funds',
  defaultCard: true,
  defaultBank: false,
  allowPartial: false,
  linkDays: 30,
};

vi.mock('@/data/use-sample-data', () => ({ useIsSampleData: () => sample }));
vi.mock('@/data/queries', () => ({
  q: {
    abilities: () => queryOptions({ queryKey: ['abilities'], queryFn: async () => null }),
    accounts: () =>
      queryOptions({
        queryKey: ['accounts'],
        queryFn: async () =>
          [
            { id: '7', name: 'Undeposited Funds', accountType: 'other-current-asset', active: true },
            { id: '8', name: 'Checking', accountType: 'bank', active: true },
            { id: '9', name: 'Rent', accountType: 'expense', active: true },
          ] as Account[],
      }),
  },
}));
vi.mock('@/data/online-payments', () => ({
  opq: { settings: () => ({ queryKey: ['online-payments', 'settings'], queryFn: async () => SETTINGS }) },
  onlinePayments: {
    saveSettings: async (input: PaymentSettingsInput) => {
      saved.push(input);
      return SETTINGS;
    },
  },
}));

const renderPanel = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <PaymentsSettingsPanel />
      </ToastProvider>
    </QueryClientProvider>,
  );

describe('<PaymentsSettingsPanel />', () => {
  beforeEach(() => {
    saved.length = 0;
    sample = false;
  });

  it('lists providers and saves the settings', async () => {
    const user = userEvent.setup();
    renderPanel();
    expect(await screen.findByText('Test payments (development)')).toBeInTheDocument();
    expect(screen.getByText('Not configured')).toBeInTheDocument();
    const account = screen.getByLabelText('Deposit online payments to');
    await waitFor(() => expect(screen.getByRole('option', { name: 'Checking' })).toBeInTheDocument());
    expect(screen.queryByRole('option', { name: 'Rent' })).not.toBeInTheDocument();
    expect(account).toHaveValue('7');
    await user.selectOptions(account, '8');
    await user.click(screen.getByRole('checkbox', { name: 'Accept bank transfers' }));
    await user.click(screen.getByRole('checkbox', { name: 'Let customers pay part of the balance' }));
    const days = screen.getByLabelText('Links work for (days)');
    await user.clear(days);
    await user.type(days, '0');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toHaveTextContent('between 1 and 365');
    await user.clear(days);
    await user.type(days, '45');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(saved).toEqual([
        { depositAccountId: '8', defaultCard: true, defaultBank: true, allowPartial: true, linkDays: 45 },
      ]),
    );
  });

  it('explains that sample data has no online payments', () => {
    sample = true;
    renderPanel();
    expect(screen.getByText(/Sign in to a company to set them up/)).toBeInTheDocument();
  });
});

describe('payments settings helpers', () => {
  it('labels the test provider', () => {
    expect(providerLabel({ id: 'test', label: 'x' })).toBe('Test payments (development)');
    expect(providerLabel({ id: 'acme', label: 'Acme Pay' })).toBe('Acme Pay');
  });

  it('keeps the current deposit account even when it is not in the list', () => {
    expect(depositChoices([], { id: '5', name: 'Payments to deposit' })).toEqual([
      { id: '5', name: 'Payments to deposit' },
    ]);
  });

  it('checks the link validity', () => {
    expect(linkDaysError('30')).toBeNull();
    expect(linkDaysError('1.5')).toContain('whole number');
    expect(linkDaysError('400')).toContain('between 1 and 365');
  });
});
