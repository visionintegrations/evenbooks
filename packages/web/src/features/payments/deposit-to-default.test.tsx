import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { CustomerDepositFormPage } from '@/features/deposits/CustomerDepositFormPage';
import { rememberAccount } from '@/lib/default-account';
import { mockSource } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { ReceivePaymentPage } from './ReceivePaymentPage';

const accounts = [
  { id: 'undeposited', name: 'Undeposited Funds', isUndepositedFunds: true },
  { id: 'checking', name: 'Checking', isUndepositedFunds: false },
];

const forms = [
  ['Receive payment', ReceivePaymentPage, '/payments/new', 'receive-payment'],
  ['Customer deposit', CustomerDepositFormPage, '/deposits/new', 'customer-deposit'],
] as const;

describe.each(forms)('%s: the Deposit to default', (_name, Page, url, form) => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const open = async () => {
    vi.spyOn(mockSource, 'depositAccounts').mockResolvedValue(accounts);
    renderRoute(() => <Page />, { routePath: url, url });
    return screen.findByLabelText('Deposit to');
  };

  it('is Undeposited Funds the first time', async () => {
    const select = await open();
    await waitFor(() => expect(select).toHaveValue('undeposited'));
  });

  it('is the account last used on this form', async () => {
    rememberAccount(form, 'checking');
    const select = await open();
    await waitFor(() => expect(select).toHaveValue('checking'));
  });

  it('is not an account that is no longer offered (inactive)', async () => {
    rememberAccount(form, 'closed');
    const select = await open();
    await waitFor(() => expect(select).toHaveValue('undeposited'));
  });
});
