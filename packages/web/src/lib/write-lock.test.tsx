import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NEW_MENU, visibleNewMenu } from '@/app/new-menu';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { adminAbilities, roleAbilities, staffAbilities } from '@/test/predefined-roles';
import type { Ability } from './permissions';
import { isChangingCommand, isViewOnly, writeLocked, WriteLockProvider } from './write-lock';

const PATHS = [
  '/dashboard',
  '/invoices',
  '/invoices/new',
  '/invoices/5',
  '/receive-payment',
  '/pay-bills',
  '/customers/2',
  '/journal-entries/new',
  '/banking',
  '/statements/new',
  '/time/timesheet',
  '/team',
  '/mileage',
  '/migration',
  '/tie-out',
  '/attachments',
  '/reports/balance-sheet',
  '/settings',
];
const OWN = ['/account/security', '/switch-company', '/companies/new', '/system', '/portal/abc'];

const writers: [string, () => Ability[] | Promise<Ability[]>][] = [
  ['Admin', adminAbilities],
  ['Staff', staffAbilities],
  ['Accountant', () => roleAbilities('accountant')],
];

const newItems = (viewOnly: boolean) =>
  visibleNewMenu(NEW_MENU, {
    full: true,
    showPlanned: false,
    search: '',
    viewOnly,
    modules: { statements: true },
  })
    .flatMap((c) => c.items)
    .map((i) => i.label);

function show(role: Ability[], pathname = '/invoices') {
  const client = new QueryClient();
  client.setQueryData(['abilities'], role);
  return render(
    <QueryClientProvider client={client}>
      <WriteLockProvider pathname={pathname}>
        <Button variant="primary" asChild>
          <a href="/invoices/new">New invoice</a>
        </Button>
        <Button variant="primary">Save</Button>
        <Button>Delete</Button>
        <Button>Cancel</Button>
        <Button variant="primary" readOnlyOk>
          Run report
        </Button>
        <DropdownMenu open>
          <DropdownMenuContent>
            <DropdownMenuItem>Receive payment</DropdownMenuItem>
            <DropdownMenuItem>Print</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </WriteLockProvider>
    </QueryClientProvider>,
  );
}

describe('what the built-in roles can act on', () => {
  it.each(writers)('changes nothing for %s', async (_name, abilities) => {
    const role = await abilities();
    expect(role.length).toBeGreaterThan(0);
    expect(isViewOnly(role)).toBe(false);
    for (const path of [...PATHS, ...OWN]) expect(writeLocked(path, role), path).toBe(false);

    show(role);
    expect(screen.getByRole('link', { name: 'New invoice', hidden: true })).toBeInTheDocument();
    for (const name of ['Save', 'Delete'])
      expect(screen.getByRole('button', { name, hidden: true })).toBeEnabled();
    for (const name of ['Receive payment', 'Print'])
      expect(screen.getByRole('menuitem', { name })).not.toHaveAttribute('data-disabled');
  });

  it('locks every company screen for Read-only, not the person’s own', () => {
    const role = roleAbilities('read-only');
    for (const path of PATHS) expect(writeLocked(path, role), path).toBe(true);
    for (const path of OWN) expect(writeLocked(path, role), path).toBe(false);
    // Unknown or unreadable roles lock nothing; the engine decides.
    expect(writeLocked('/invoices', undefined)).toBe(false);
    expect(writeLocked('/invoices', null)).toBe(false);
  });

  it('disables what changes something for Read-only, and leaves the rest', () => {
    show(roleAbilities('read-only'));
    for (const name of ['New invoice', 'Save', 'Delete'])
      expect(screen.getByRole('button', { name, hidden: true })).toBeDisabled();
    for (const name of ['Cancel', 'Run report'])
      expect(screen.getByRole('button', { name, hidden: true })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: 'Receive payment' })).toHaveAttribute('data-disabled');
    expect(screen.getByRole('menuitem', { name: 'Print' })).not.toHaveAttribute('data-disabled');
  });

  it('offers a read-only member nothing to create under "+ New"', () => {
    expect(newItems(true)).toEqual(['Statement']);
    expect(newItems(false)).toContain('Invoice');
    expect(newItems(false)).toContain('Journal entry');
  });

  it('tells changing commands from the others', () => {
    for (const label of ['Edit', 'Delete', 'Void', 'Send', 'Copy', 'Make inactive', 'Receive payment'])
      expect(isChangingCommand(label), label).toBe(true);
    for (const label of [
      'Accept selected',
      'Clear row',
      'Give a refund',
      'End schedule',
      'Share link',
      'Share portal link',
      'Write check',
    ])
      expect(isChangingCommand(label), label).toBe(true);
    for (const label of ['View', 'Print', 'Export to CSV', 'Copy link', 'Run report', 'Cancel', 'Close'])
      expect(isChangingCommand(label), label).toBe(false);
  });
});
