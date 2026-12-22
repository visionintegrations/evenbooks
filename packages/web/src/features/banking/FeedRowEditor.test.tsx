import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as BankingSource from '@/data/banking/source';
import type { FeedLine } from '@/data/banking/types';
import { FeedRowEditor, type FeedAction } from './FeedRowEditor';

// The engine answers Find match with recorded payments; the real mapper builds the labels.
vi.mock('@/data/engine/http', () => ({
  request: vi.fn(async () => ({
    perfectMatches: [
      {
        transactionType: 'BillPayment',
        transactionId: 41,
        transactionNo: 'BP-7',
        date: '2026-03-02',
        amount: 75,
      },
    ],
    possibleMatches: [
      {
        transactionType: 'PaymentReceive',
        transactionId: 52,
        transactionNo: 'PR-9',
        date: '2026-03-01',
        amount: 120,
      },
      {
        referenceType: 'CashflowTransaction',
        transactionType: 'OwnerContribution',
        transactionId: 63,
        transactionNo: 'TR-4',
        date: '2026-03-01',
        amount: 35,
      },
    ],
  })),
}));
vi.mock('@/data/banking/source', async (orig) => {
  const real = await orig<typeof BankingSource>();
  const { engineBanking } = await import('@/data/banking/engine');
  const { mockBanking } = await import('@/mocks/banking');
  return { ...real, bankingDs: () => ({ ...mockBanking, matches: engineBanking.matches }) };
});

const line = (amount: number): FeedLine => ({
  id: '9',
  date: '2026-03-02',
  description: 'ACME',
  payee: null,
  referenceNo: null,
  amount,
  status: 'review',
  suggestion: null,
  result: null,
});

function renderEditor(amount: number, onDone: (a: FeedAction) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FeedRowEditor txn={line(amount)} accountId="1" onDone={onDone} onExclude={() => {}} />
    </QueryClientProvider>,
  );
}

describe('<FeedRowEditor /> Find match with recorded payments', () => {
  it('lists Bill payment and Payment and matches a bill payment by its type and id', async () => {
    const onDone = vi.fn();
    const user = userEvent.setup();
    renderEditor(-7500, onDone);
    await user.click(screen.getByRole('radio', { name: 'Find match' }));
    expect(await screen.findByText('Bill payment BP-7')).toBeInTheDocument();
    expect(screen.getByText('Payment PR-9')).toBeInTheDocument();
    // The perfect match is already ticked.
    expect(screen.getByRole('checkbox', { name: /Bill payment BP-7/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Match' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'match',
        matches: [{ referenceType: 'BillPayment', referenceId: '41' }],
      }),
    );
  });

  it('matches a payment received by its type and id', async () => {
    const onDone = vi.fn();
    const user = userEvent.setup();
    renderEditor(12000, onDone);
    await user.click(screen.getByRole('radio', { name: 'Find match' }));
    await user.click(await screen.findByRole('checkbox', { name: /Bill payment BP-7/ }));
    await user.click(screen.getByRole('checkbox', { name: /^Payment PR-9/ }));
    await user.click(screen.getByRole('button', { name: 'Match' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'match',
        matches: [{ referenceType: 'PaymentReceive', referenceId: '52' }],
      }),
    );
  });

  it('matches a bank transaction by its match type, not its subtype', async () => {
    const onDone = vi.fn();
    const user = userEvent.setup();
    renderEditor(3500, onDone);
    await user.click(screen.getByRole('radio', { name: 'Find match' }));
    await user.click(await screen.findByRole('checkbox', { name: /Bill payment BP-7/ }));
    await user.click(screen.getByRole('checkbox', { name: /Owner Contribution TR-4/ }));
    await user.click(screen.getByRole('button', { name: 'Match' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'match',
        matches: [{ referenceType: 'CashflowTransaction', referenceId: '63' }],
      }),
    );
  });
});
