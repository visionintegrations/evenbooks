import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { CustomFieldsBlock } from './CustomFieldsBlock';
import { CustomFieldsPage } from './CustomFieldsPage';
import { useCustomFieldValues } from './use-custom-field-values';
import { cfs } from './queries';

// Radix checkboxes measure with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );

describe('Custom fields page (sample data)', () => {
  it('lists fields and adds a text field used on bills', async () => {
    const user = userEvent.setup();
    wrap(<CustomFieldsPage />);
    expect(await screen.findByText('Crew lead')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add field' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a name.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Name'), 'Job code');
    await user.click(screen.getByRole('checkbox', { name: 'Bills' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('cell', { name: 'Job code' })).toBeInTheDocument();
    const saved = (await cfs().list()).find((f) => f.name === 'Job code');
    expect(saved?.targets).toEqual([{ entityType: 'Bill', printOnForm: false }]);
  });
});

function BlockHarness({ id }: { id?: string }) {
  const cf = useCustomFieldValues('SaleInvoice', id);
  return (
    <>
      <CustomFieldsBlock state={cf} />
      <button type="button" onClick={() => void cf.save('77')}>
        save
      </button>
    </>
  );
}

describe('CustomFieldsBlock', () => {
  it('shows the fields for a new invoice and saves the value after the invoice id is known', async () => {
    const user = userEvent.setup();
    wrap(<BlockHarness />);
    const input = await screen.findByLabelText('Crew lead');
    await user.type(input, 'Dana');
    await user.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(async () =>
      expect((await cfs().getValues('SaleInvoice', '77')).find((f) => f.name === 'Crew lead')?.value).toBe(
        'Dana',
      ),
    );
  });

  it('renders nothing when no field applies', async () => {
    const { container } = wrap(
      <CustomFieldsBlock
        state={{
          fields: [],
          edits: {},
          problems: {},
          setValue: () => {},
          save: async () => null,
          failed: null,
          retry: async () => null,
          check: () => null,
        }}
      />,
    );
    expect(container.querySelector('section')).toBeNull();
  });
});
