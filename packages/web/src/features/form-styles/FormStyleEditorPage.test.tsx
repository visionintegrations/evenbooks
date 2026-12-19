import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as Fs from '@/data/form-styles';
import type { FormStyleAttributes } from '@/data/form-styles';
import { renderRoute } from '@/test/render-route';
import { FormStyleEditorPage } from './FormStyleEditorPage';

const previews: FormStyleAttributes[] = [];
const created: { name: string; attributes: FormStyleAttributes }[] = [];
vi.mock('@/data/form-styles', async (importOriginal) => {
  const real = await importOriginal<typeof Fs>();
  return {
    ...real,
    fss: () => ({
      ...real.sampleFormStyles,
      preview: async (_r: Fs.FormStyleResource, a: FormStyleAttributes) => {
        previews.push(a);
        return `<html><body><p>Due label: ${String(a.dueDateLabel)}</p><script>parent.x=1</script></body></html>`;
      },
      create: async (s: { name: string; attributes: FormStyleAttributes }) => {
        created.push(s);
        return 'new1';
      },
    }),
  };
});

describe('<FormStyleEditorPage /> (M8 P8)', () => {
  it('starts a new invoice style, previews in a sandboxed iframe, and saves only valid colours', async () => {
    const user = userEvent.setup();
    const { router } = renderRoute(() => <FormStyleEditorPage />, {
      routePath: '/settings/forms/new',
      url: '/settings/forms/new?type=SaleInvoice',
    });
    const frame = (await screen.findByTitle('Form preview')) as HTMLIFrameElement;
    expect(frame.getAttribute('sandbox')).toBe('');
    await waitFor(() => expect(frame.getAttribute('srcdoc')).toContain('Due label: Date due'));
    expect(frame.getAttribute('src')).toBeNull();

    await user.click(screen.getByRole('tab', { name: 'Content' }));
    fireEvent.change(screen.getByLabelText('Label for Due date'), { target: { value: 'Pay by' } });
    await waitFor(() => expect(frame.getAttribute('srcdoc')).toContain('Due label: Pay by'), {
      timeout: 2000,
    });
    await user.click(screen.getByLabelText('Print Due date'));
    expect(screen.getByLabelText('Label for Due date')).toBeDisabled();

    await user.click(screen.getByRole('tab', { name: 'Design' }));
    fireEvent.change(screen.getByLabelText('Main colour'), { target: { value: 'blue' } });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Enter a hex colour/)).toBeInTheDocument();
    expect(created).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Main colour #2f6f4e' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]!.attributes).toMatchObject({
      primaryColor: '#2f6f4e',
      showDueDate: false,
      dueDateLabel: 'Pay by',
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/forms'));
  });

  it('has a visible Close and Cancel that ask before discarding edits', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { router } = renderRoute(() => <FormStyleEditorPage />, {
      routePath: '/settings/forms/new',
      url: '/settings/forms/new?type=SaleInvoice',
    });
    await screen.findByTitle('Form preview');
    await user.click(screen.getByRole('tab', { name: 'Content' }));
    fireEvent.change(screen.getByLabelText('Label for Due date'), { target: { value: 'Pay by' } });
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(router.state.location.pathname).toBe('/settings/forms/new');
    confirm.mockRestore();
  });
});
