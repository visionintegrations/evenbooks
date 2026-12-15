import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { resetAbilities } from '@/data/engine/abilities';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { ExportPage } from './ExportPage';

describe('Export data', () => {
  beforeEach(() => resetAbilities());
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('disables lists the role can’t view', async () => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' });
    stubEngine((req) =>
      new URL(req.url).pathname === '/api/dashboard/boot'
        ? { body: { abilities: [{ subject: 'Customer', action: 'View' }] } }
        : undefined,
    );
    renderRoute(() => <ExportPage />, { routePath: '/export' });
    const customers = await screen.findByTestId('export-customers');
    expect(await within(customers).findByRole('button', { name: 'Export Customers as CSV' })).toBeEnabled();
    const vendors = screen.getByTestId('export-vendors');
    expect(within(vendors).getByText('Your role can’t view this list.')).toBeInTheDocument();
    expect(within(vendors).getByRole('button', { name: 'Export Vendors as Excel' })).toBeDisabled();
  });

  it('disables every export on sample data', async () => {
    renderRoute(() => <ExportPage />, { routePath: '/export' });
    expect(await screen.findByText(/sample data has none/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export Invoices as CSV' })).toBeDisabled();
  });
});
