import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as Send from '@/data/send';
import type { MailDraft } from '@/data/send';
import { SendFormDialog } from './SendFormDialog';

let configured = true;
vi.mock('@/data/send', async (importOriginal) => {
  const real = await importOriginal<typeof Send>();
  return {
    ...real,
    sendQueries: {
      ...real.sendQueries,
      mailConfigured: () => ({ queryKey: ['send', 'mail-configured'], queryFn: async () => configured }),
    },
  };
});

const draft: MailDraft = {
  to: ['ar@pine.example'],
  cc: [],
  subject: 'Invoice 1001 from us',
  message: 'Thanks for your business.',
  attachPdf: true,
};

function renderDialog(props: Partial<React.ComponentProps<typeof SendFormDialog>> = {}) {
  const onSend = vi.fn(async (_d: MailDraft) => undefined);
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SendFormDialog
        title="Send invoice 1001"
        loadDraft={async () => draft}
        onSend={onSend}
        onClose={onClose}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { onSend, onClose };
}

describe('SendFormDialog', () => {
  beforeEach(() => {
    configured = true;
  });

  it('prefills from the engine draft and sends the edited fields', async () => {
    const { onSend } = renderDialog();
    expect(await screen.findByLabelText('To')).toHaveValue('ar@pine.example');
    expect(screen.getByLabelText('Subject')).toHaveValue('Invoice 1001 from us');
    fireEvent.change(screen.getByLabelText('Cc'), {
      target: { value: 'boss@pine.example, ar@pine.example' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /Attach PDF/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(onSend.mock.calls[0]?.[0]).toEqual({
      ...draft,
      cc: ['boss@pine.example', 'ar@pine.example'],
      attachPdf: false,
    });
  });

  it('blocks sending without a valid To and shows the engine error', async () => {
    const { onSend } = renderDialog({
      loadDraft: async () => ({ ...draft, to: [] }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Enter at least one email address in To.')).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('says email is not set up and keeps Send off', async () => {
    configured = false;
    renderDialog();
    expect(await screen.findByText(/Email is not set up on this server/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('replaces To and Cc with a note in per-recipient mode', async () => {
    const { onSend } = renderDialog({
      recipientsNote: 'Each customer gets their own statement.',
      loadDraft: async () => ({ ...draft, to: [] }),
    });
    expect(await screen.findByText('Each customer gets their own statement.')).toBeInTheDocument();
    expect(screen.queryByLabelText('To')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(onSend).toHaveBeenCalled());
  });

  it('shows a send failure and stays open', async () => {
    const onSend = vi.fn(async () => {
      throw new Error('The email could not be sent. Try again later.');
    });
    renderDialog({ onSend });
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }));
    expect(await screen.findByText('The email could not be sent. Try again later.')).toBeInTheDocument();
  });
});
