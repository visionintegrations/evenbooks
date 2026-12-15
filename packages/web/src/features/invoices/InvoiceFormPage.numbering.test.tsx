import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { InvoiceInput, Preferences } from '@/data/types';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { InvoiceEditPage, InvoiceFormPage } from './InvoiceFormPage';

// Validation is covered by the invoice schema tests; here every submit is valid.
vi.mock('@hookform/resolvers/zod', () => ({
  zodResolver: () => async (values: unknown) => ({ values, errors: {} }),
}));

/** Settings → Sales (G39); tests change it before rendering. */
const prefs = { value: {} as Partial<Preferences>, fail: false };

const NUMBERED: Partial<Preferences> = {
  invoiceAutoNumber: true,
  invoicePrefix: 'INV-',
  invoiceNextNumber: '0042',
  invoiceMessage: 'Payment due on receipt.',
};

describe('<InvoiceFormPage /> numbering and default message (G39)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    resetMockState();
    prefs.value = {};
    prefs.fail = false;
    const base = await mockSource.preferences();
    vi.spyOn(mockSource, 'preferences').mockImplementation(async () => {
      if (prefs.fail) throw new Error('settings down');
      return { ...base, ...prefs.value };
    });
  });

  it('a new invoice starts with the next invoice number and default message from Settings', async () => {
    prefs.value = { ...NUMBERED };
    const save = vi
      .spyOn(mockSource, 'saveInvoice')
      .mockImplementation(async (_id: string | null, input: InvoiceInput) => ({
        id: '77',
        invoiceNo: input.invoiceNo,
      }));
    const user = userEvent.setup();
    renderRoute(() => <InvoiceFormPage />, { routePath: '/invoices/new' });
    expect(await screen.findByLabelText('Invoice no.')).toHaveValue('INV-0042');
    expect(screen.getByLabelText('Message on invoice')).toHaveValue('Payment due on receipt.');
    // Save and new: the blank form shows the number the engine moved on to.
    prefs.value = { ...prefs.value, invoiceNextNumber: '0043' };
    await user.click(screen.getByRole('button', { name: 'More save options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Save and new' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![1]).toMatchObject({
      invoiceNo: 'INV-0042',
      message: 'Payment due on receipt.',
    });
    await waitFor(() => expect(screen.getByLabelText('Invoice no.')).toHaveValue('INV-0043'));
    expect(screen.getByLabelText('Message on invoice')).toHaveValue('Payment due on receipt.');
  });

  it('if the settings re-read after Save and new fails, the number is blank and the message kept', async () => {
    prefs.value = { ...NUMBERED };
    const save = vi.spyOn(mockSource, 'saveInvoice').mockResolvedValue({ id: '77', invoiceNo: 'INV-0042' });
    const user = userEvent.setup();
    renderRoute(() => <InvoiceFormPage />, { routePath: '/invoices/new' });
    expect(await screen.findByLabelText('Invoice no.')).toHaveValue('INV-0042');
    prefs.fail = true;
    await user.click(screen.getByRole('button', { name: 'More save options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Save and new' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByLabelText('Invoice no.')).toHaveValue(''));
    expect(screen.getByLabelText('Message on invoice')).toHaveValue('Payment due on receipt.');
  });

  it('with custom invoice numbers the number starts blank', async () => {
    prefs.value = { ...NUMBERED, invoiceAutoNumber: false };
    renderRoute(() => <InvoiceFormPage />, { routePath: '/invoices/new' });
    expect(await screen.findByLabelText('Invoice no.')).toHaveValue('');
    expect(screen.getByLabelText('Message on invoice')).toHaveValue('Payment due on receipt.');
  });

  it('opens blank when Settings cannot be read, and the engine numbers the invoice', async () => {
    prefs.fail = true;
    renderRoute(() => <InvoiceFormPage />, { routePath: '/invoices/new' });
    expect(await screen.findByLabelText('Invoice no.')).toHaveValue('');
    expect(screen.getByLabelText('Message on invoice')).toHaveValue('');
  });

  it('editing a saved invoice keeps its own number and message, not the Settings defaults', async () => {
    prefs.value = { ...NUMBERED };
    const [first] = await mockSource.invoices({});
    const saved = await mockSource.invoice(first!.id);
    renderRoute(() => <InvoiceEditPage />, { routePath: '/invoices/$id', url: `/invoices/${saved.id}` });
    expect(await screen.findByLabelText('Invoice no.')).toHaveValue(saved.invoiceNo);
    expect(screen.getByLabelText('Message on invoice')).toHaveValue(saved.message);
  });

  it('sample data: the next invoice number follows the invoices already saved', async () => {
    vi.mocked(mockSource.preferences).mockRestore();
    const before = await mockSource.preferences();
    await mockSource.saveInvoice(null, emptyInput());
    const after = await mockSource.preferences();
    expect(Number(after.invoiceNextNumber)).toBe(Number(before.invoiceNextNumber) + 1);
  });
});

function emptyInput(): InvoiceInput {
  return {
    customerId: '',
    invoiceDate: '2026-12-12',
    dueDate: '2026-12-12',
    invoiceNo: '',
    lines: [],
  } as unknown as InvoiceInput;
}
