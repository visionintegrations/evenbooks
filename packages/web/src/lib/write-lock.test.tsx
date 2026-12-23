import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NEW_MENU, visibleNewMenu } from '@/app/new-menu';
import { Button } from '@/components/ui/button';
import { roleAbilities } from '@/test/predefined-roles';
import { canWith } from './permissions';
import { isChangingCommand, writeLock, WriteLockProvider } from './write-lock';

const reader = canWith(roleAbilities('read-only'));
const accountant = canWith(roleAbilities('accountant'));
const PATHS = [
  '/invoices',
  '/invoices/new',
  '/invoices/5',
  '/receive-payment',
  '/pay-bills',
  '/bills/3',
  '/customers/2',
  '/journal-entries/new',
  '/banking',
];
const newItems = (can: typeof reader) =>
  visibleNewMenu(NEW_MENU, { full: true, showPlanned: false, search: '', can, modules: { statements: true } })
    .flatMap((c) => c.items)
    .map((i) => i.label);

describe('what the built-in roles can act on', () => {
  it('locks every document screen for Read-only and none for the Accountant', () => {
    for (const path of PATHS) {
      expect(writeLock(path, reader), path).toEqual({ buttons: true, menus: true });
      expect(writeLock(path, accountant), path).toEqual({ buttons: false, menus: false });
    }
    expect(writeLock('/account/security', reader)).toEqual({ buttons: false, menus: false });
    expect(writeLock('/reports/balance-sheet', reader)).toEqual({ buttons: false, menus: false });
  });

  it('offers a read-only member nothing to create under "+ New"', () => {
    expect(newItems(reader)).toEqual(['Statement']);
    expect(newItems(accountant)).toContain('Invoice');
    expect(newItems(accountant)).toContain('Journal entry');
  });

  it('tells changing menu commands from the others', () => {
    for (const label of ['Edit', 'Delete', 'Void', 'Send', 'Copy', 'Make inactive', 'Receive payment'])
      expect(isChangingCommand(label), label).toBe(true);
    for (const label of ['View', 'Print', 'Export to CSV', 'Copy link', 'Run report'])
      expect(isChangingCommand(label), label).toBe(false);
  });

  it('disables primary buttons and links, not the others', async () => {
    const client = new QueryClient();
    client.setQueryData(['abilities'], roleAbilities('read-only'));
    render(
      <QueryClientProvider client={client}>
        <WriteLockProvider pathname="/invoices">
          <Button variant="primary" asChild>
            <a href="/invoices/new">New invoice</a>
          </Button>
          <Button variant="primary">Save</Button>
          <Button>Cancel</Button>
        </WriteLockProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button', { name: 'New invoice' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });
});
