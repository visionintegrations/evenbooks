import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { mockSource, resetMockState } from '@/mocks/api';
import { AccountingSettingsSection } from './AccountingSettingsSection';

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <AccountingSettingsSection />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('<AccountingSettingsSection /> on sample data', () => {
  beforeEach(() => resetMockState());

  it('changes the first month of the fiscal year', async () => {
    const user = userEvent.setup();
    renderSection();
    expect(await screen.findByText('January')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit First month of fiscal year' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'First month of fiscal year' }), 'April');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await mockSource.fiscalYear()).startMonth).toBe(4));
    expect(await screen.findByText('April')).toBeInTheDocument();
  });

  it('warns that a new first month re-cuts closed periods when the books are closed', async () => {
    const user = userEvent.setup();
    await mockSource.saveClosingDate({ closingDate: '2025-12-31', mode: 'warn' });
    renderSection();
    expect(await screen.findByText(/Closed through/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit First month of fiscal year' }));
    expect(screen.queryByText(/books are closed through/)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'First month of fiscal year' }), 'April');
    expect(screen.getByRole('alert')).toHaveTextContent(
      /books are closed through .*Retained Earnings and Net Income/,
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'First month of fiscal year' }), 'January');
    expect(screen.queryByText(/books are closed through/)).not.toBeInTheDocument();
  });

  it('closes the books with a password, checking length and confirmation', async () => {
    const user = userEvent.setup();
    renderSection();
    expect(await screen.findByText('Off')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit Close the books' }));
    await user.click(screen.getByRole('checkbox', { name: 'Close the books' }));
    await user.type(screen.getByLabelText('Closing date'), '2025-12-31');
    await user.click(screen.getByLabelText(/ask for the closing-date password/));
    await user.type(screen.getByLabelText('Password'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The password needs at least 6 characters.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Password'), 'defg');
    await user.type(screen.getByLabelText('Confirm password'), 'abcdefX');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The passwords don’t match.')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Confirm password'));
    await user.type(screen.getByLabelText('Confirm password'), 'abcdefg');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Closed through .* password needed for changes/)).toBeInTheDocument();
    expect(await mockSource.closingDate()).toEqual({
      closingDate: '2025-12-31',
      mode: 'password',
      hasPassword: true,
    });
  });
});
