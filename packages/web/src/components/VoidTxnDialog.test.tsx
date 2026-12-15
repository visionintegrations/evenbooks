import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiError } from '@/lib/api/errors';
import { VoidTxnDialog, voidErrorText } from './VoidTxnDialog';

describe('voidErrorText', () => {
  it('keeps the engine message for a dependant (receipt in a bank deposit)', () => {
    const err = new ApiError('The receipt is included in a bank deposit.', 400, ['DOCUMENT_HAS_DEPENDANTS']);
    expect(voidErrorText(err)).toBe('The receipt is included in a bank deposit.');
  });

  it('words reconciled, already voided and closed-books refusals in our own text', () => {
    expect(voidErrorText(new ApiError('x', 400, ['DOCUMENT_RECONCILED']))).toMatch(/reconciliation/);
    expect(voidErrorText(new ApiError('x', 400, ['DOCUMENT_ALREADY_VOIDED']))).toBe(
      'This transaction is already voided.',
    );
    expect(voidErrorText(new ApiError('x', 400, ['CLOSING_DATE_PASSWORD_REQUIRED']))).toMatch(
      /books are closed/,
    );
    expect(voidErrorText(new ApiError('x', 400, ['TRANSACTIONS_DATE_LOCKED']))).toMatch(/books are closed/);
  });

  it('falls back to the error message', () => {
    expect(voidErrorText(new Error('Network down'))).toBe('Network down');
  });
});

describe('VoidTxnDialog', () => {
  it('voids with the reason and reports success', async () => {
    const onVoid = vi.fn().mockResolvedValue(undefined);
    const onVoided = vi.fn();
    render(
      <VoidTxnDialog
        open
        what="sales receipt"
        effect="Its sale is reversed."
        onVoid={onVoid}
        onClose={() => {}}
        onVoided={onVoided}
      />,
    );
    expect(screen.getByText(/stays on file, marked as voided/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Reason (optional)'), { target: { value: 'Wrong customer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Void sales receipt' }));
    await waitFor(() => expect(onVoided).toHaveBeenCalled());
    expect(onVoid).toHaveBeenCalledWith('Wrong customer');
  });

  it('shows the refusal and stays open', async () => {
    const onVoid = vi
      .fn()
      .mockRejectedValue(
        new ApiError('The receipt is included in a bank deposit.', 400, ['DOCUMENT_HAS_DEPENDANTS']),
      );
    const onVoided = vi.fn();
    render(
      <VoidTxnDialog
        open
        what="sales receipt"
        effect=""
        onVoid={onVoid}
        onClose={() => {}}
        onVoided={onVoided}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Void sales receipt' }));
    expect(await screen.findByText('The receipt is included in a bank deposit.')).toBeTruthy();
    expect(onVoided).not.toHaveBeenCalled();
  });

  it('offers the unapply action next to a "remove those first" refusal only', async () => {
    const unapply = vi.fn();
    const onVoid = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('x', 400, ['DOCUMENT_RECONCILED']))
      .mockRejectedValueOnce(
        new ApiError('The credit note is refunded or applied to invoices. Remove those first.', 400, [
          'DOCUMENT_HAS_DEPENDANTS',
        ]),
      );
    render(
      <VoidTxnDialog
        open
        what="credit memo"
        effect=""
        onVoid={onVoid}
        onClose={() => {}}
        onVoided={() => {}}
        unapply={{ label: 'Show where it’s applied', onClick: unapply }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Void credit memo' }));
    expect(await screen.findByText(/finished bank reconciliation/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show where it’s applied' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Void credit memo' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show where it’s applied' }));
    expect(unapply).toHaveBeenCalled();
  });
});
