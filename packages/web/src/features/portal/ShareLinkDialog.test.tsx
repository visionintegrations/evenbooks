import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '@/components/ui/toast';
import type * as OnlinePayments from '@/data/online-payments';
import { mapSettings } from '@/data/online-payments';
import { ShareLinkDialog } from './ShareLinkDialog';
import { sameOptions } from './OnlinePaymentsSection';

const calls: string[] = [];
vi.mock('@/data/online-payments', async (importOriginal) => ({
  ...(await importOriginal<typeof OnlinePayments>()),
  onlinePayments: {
    createInvoiceLink: async (id: string, expiry?: string) => {
      calls.push(`create invoice ${id} ${expiry ?? ''}`);
      return { token: 't', url: 'http://localhost/invoice/t', expiresAt: '2027-01-31T00:00:00Z' };
    },
    revokeInvoiceLink: async (id: string) => {
      calls.push(`revoke invoice ${id}`);
    },
    createPortalLink: async (id: string) => {
      calls.push(`create portal ${id}`);
      return { token: 'p', url: 'http://localhost/portal/p', expiresAt: null };
    },
    revokePortalLink: async (id: string) => {
      calls.push(`revoke portal ${id}`);
    },
  },
}));

const renderDialog = (kind: 'invoice' | 'portal') =>
  render(
    <ToastProvider>
      <ShareLinkDialog
        target={{ kind, id: '5', label: kind === 'invoice' ? '1001' : 'A Customer' }}
        onClose={() => {}}
      />
    </ToastProvider>,
  );

describe('<ShareLinkDialog />', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('creates an invoice link with an expiry, shows it, and turns it off', async () => {
    const user = userEvent.setup();
    renderDialog('invoice');
    expect(screen.getByText('Share invoice 1001')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Expires on (optional)'), '2099-01-31');
    await user.click(screen.getByRole('button', { name: 'Create link' }));
    expect(await screen.findByLabelText('Link')).toHaveValue('http://localhost/invoice/t');
    expect(screen.getByText('Works until 01/31/2027.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    await user.click(screen.getByRole('button', { name: 'Turn off link' }));
    await waitFor(() => expect(calls).toEqual(['create invoice 5 2099-01-31', 'revoke invoice 5']));
    expect(screen.queryByLabelText('Link')).not.toBeInTheDocument();
  });

  it('refuses an expiry date in the past', async () => {
    const user = userEvent.setup();
    renderDialog('invoice');
    await user.type(screen.getByLabelText('Expires on (optional)'), '2000-01-01');
    await user.click(screen.getByRole('button', { name: 'Create link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('from today on');
    expect(calls).toEqual([]);
  });

  it('creates a customer portal link', async () => {
    const user = userEvent.setup();
    renderDialog('portal');
    expect(screen.getByText('Share portal link for A Customer')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create link' }));
    expect(await screen.findByLabelText('Link')).toHaveValue('http://localhost/portal/p');
    expect(calls).toEqual(['create portal 5']);
  });
});

describe('online payments data helpers', () => {
  it('maps settings from the wire', () => {
    const s = mapSettings({
      providers: [{ id: 'test', label: 'Test', enabled: true, methods: ['card', 'bank'] }],
      provider: 'test',
      enabled: true,
      depositAccountId: 12 as unknown as string,
      depositAccountName: 'Undeposited Funds',
      defaultCard: true,
      defaultBank: false,
      allowPartial: true,
      linkDays: 14,
    });
    expect(s.depositAccountId).toBe('12');
    expect(s.providers[0]!.methods).toEqual(['card', 'bank']);
    expect(s.linkDays).toBe(14);
    expect(mapSettings({}).linkDays).toBe(30);
  });

  it('compares invoice options', () => {
    const a = { card: true, bank: false, allowPartial: false };
    expect(sameOptions(a, { ...a })).toBe(true);
    expect(sameOptions(a, { ...a, bank: true })).toBe(false);
  });
});
