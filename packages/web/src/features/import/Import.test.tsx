import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { qboImportApi, QboImportError } from '@/data/engine/qboImport';
import { resetAbilities } from '@/data/engine/abilities';
import { ApiError } from '@/lib/api/errors';
import { setSession } from '@/lib/auth/session';
import { mockSource } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { ImportHubPage } from './ImportHubPage';
import { ImportWizardPage } from './ImportWizardPage';
import type { QboPlan } from './types';

const role = (...pairs: string[]) =>
  pairs.map((p) => {
    const [subject = '', action = ''] = p.split(':');
    return { subject, action };
  });

const renderHub = () => renderRoute(ImportHubPage, { routePath: '/migration' });
const renderWizard = (resource: string) =>
  renderRoute(ImportWizardPage, { routePath: '/migration/$resource', url: `/migration/${resource}` });

const csv = (name = 'export.csv') => new File(['Customer\nAcme'], name, { type: 'text/csv' });

async function uploadAndCheck(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.upload(await screen.findByLabelText(label), csv());
  await user.click(screen.getByRole('button', { name: 'Check file' }));
}

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('<ImportHubPage />', () => {
  it('lists seven ordered steps, the sample marker and the opening-balances link', async () => {
    renderHub();
    const steps = await screen.findByRole('list', { name: 'Import steps' });
    const cards = within(steps).getAllByRole('group');
    expect(cards.map((c) => within(c).getByRole('heading').textContent)).toEqual([
      'Step 1: Chart of accounts',
      'Step 2: Customers',
      'Step 3: Vendors',
      'Step 4: Products and services',
      'Step 5: Open invoices',
      'Step 6: Unpaid bills',
      'Step 7: Opening balances',
    ]);
    expect(screen.getByText('Sample data')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Open Opening balances' })).toHaveAttribute(
      'href',
      '/migration/opening-balances',
    );
    expect(screen.getByRole('link', { name: 'Start Customers' })).toHaveAttribute(
      'href',
      '/migration/customers',
    );
    expect(within(cards[0]!).getByText('Not started')).toBeInTheDocument();
    expect(within(cards[4]!).getByText(/post against Opening Balance Equity/)).toBeInTheDocument();
  });

  it('disables steps the role cannot use and says why', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue(role('Customer:View', 'Customer:Create'));
    renderHub();
    await screen.findByRole('link', { name: 'Start Customers' });
    expect(screen.getByRole('button', { name: 'Start Chart of accounts' })).toBeDisabled();
    expect(screen.getByText("Your role can't add accounts, so you can't import them.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Opening balances' })).toBeDisabled();
    expect(screen.getByText("Your role can't add journal entries.")).toBeInTheDocument();
  });
});

describe('<ImportHubPage /> transactions (G38)', () => {
  it('lists the transaction types after the lists', async () => {
    renderHub();
    const steps = await screen.findByRole('list', { name: 'Transaction import steps' });
    const cards = within(steps).getAllByRole('group');
    expect(cards.map((c) => within(c).getByRole('heading').textContent)).toEqual([
      'Step 1: Journal entries',
      'Step 2: Expenses',
      'Step 3: Estimates',
      'Step 4: Sales receipts',
      'Step 5: Credit memos',
      'Step 6: Payments received',
      'Step 7: Bill payments',
      'Step 8: Vendor credits',
    ]);
    const more = screen.getByRole('list', { name: 'More list import steps' });
    expect(
      within(more)
        .getAllByRole('group')
        .map((c) => within(c).getByRole('heading').textContent),
    ).toEqual(['Step 1: Product categories', 'Step 2: Sales tax rates']);
    expect(await screen.findByRole('link', { name: 'Start Journal entries' })).toHaveAttribute(
      'href',
      '/migration/journal-entries',
    );
  });

  it('gives each card its own ids, so every card is named by its own title', async () => {
    const { container } = renderHub();
    const lists = await screen.findByRole('list', { name: 'Transaction import steps' });
    expect(within(lists).getByRole('group', { name: 'Step 1: Journal entries' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Import steps' })).getByRole('group', {
        name: 'Step 1: Chart of accounts',
      }),
    ).toBeInTheDocument();
    const ids = [...container.querySelectorAll('[id]')].map((el) => el.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('checks and imports journal entries on sample data without a conversion date', async () => {
    const user = userEvent.setup();
    renderWizard('journal-entries');
    expect(await screen.findByText(/rows with the same number make one transaction/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Conversion date/)).not.toBeInTheDocument();
    await uploadAndCheck(user, 'Journal entries file');
    const rows = await screen.findByRole('table', { name: 'Rows in your file' });
    expect(within(rows).getByText('JE-101')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Import 1 transaction' }));
    const results = await screen.findByLabelText('Import results');
    expect(within(results).getByText('Created').nextSibling).toHaveTextContent('1');
    expect(screen.getByRole('link', { name: 'Next: Expenses' })).toHaveAttribute(
      'href',
      '/migration/expenses',
    );
  });
});

describe('<ImportWizardPage /> on sample data', () => {
  it('uploads, checks, blocks import on errors until skipped, then shows the summary', async () => {
    const user = userEvent.setup();
    renderWizard('customers');
    expect(await screen.findByText('Sample data')).toBeInTheDocument();
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('Upload');
    await uploadAndCheck(user, 'Customers file');

    const map = await screen.findByRole('table', { name: 'Column matching' });
    expect(within(map).getByText('Customer full name')).toBeInTheDocument();
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('Check');
    const rows = screen.getByRole('table', { name: 'Rows in your file' });
    expect(within(rows).getByText("Email: Email isn't valid")).toBeInTheDocument();
    expect(within(rows).getByText(/Net 45/)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Errors (1)' }));
    await waitFor(() => expect(within(rows).queryByText('Maple Row Bakery')).not.toBeInTheDocument());
    expect(within(rows).getByText('Pebble Creek Dental')).toBeInTheDocument();

    const importButton = screen.getByRole('button', { name: 'Import 3 rows' });
    expect(importButton).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download issues (CSV)' })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Skip rows with errors' }));
    expect(importButton).toBeEnabled();
    await user.click(importButton);

    const results = await screen.findByLabelText('Import results');
    expect(within(results).getByText('Created').nextSibling).toHaveTextContent('2');
    expect(within(results).getByText('Updated').nextSibling).toHaveTextContent('1');
    expect(within(results).getByText('Skipped').nextSibling).toHaveTextContent('1');
    expect(screen.getByRole('link', { name: 'Next: Vendors' })).toHaveAttribute('href', '/migration/vendors');
    expect(JSON.parse(sessionStorage.getItem('evenbooks.import.status')!)).toEqual({
      customers: { state: 'imported', count: 3 },
    });
  });

  it('requires a conversion date for open invoices', async () => {
    const user = userEvent.setup();
    renderWizard('invoices');
    await uploadAndCheck(user, 'Open invoices file');
    expect(
      await screen.findByText('Enter the conversion date: open items are dated on or before it.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('Upload');
  });

  it('lets a role without Edit check a file but not import it', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue(role('Vendor:View', 'Vendor:Create'));
    const user = userEvent.setup();
    renderWizard('vendors');
    await uploadAndCheck(user, 'Vendors file');
    expect(await screen.findByText(/can't edit vendors, so you can check this file/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Import \d/ })).not.toBeInTheDocument();
  });

  it('says so for an unknown data type', async () => {
    renderWizard('payroll');
    expect(await screen.findByText("That data type can't be imported.")).toBeInTheDocument();
  });
});

describe('<ImportWizardPage /> against the engine', () => {
  const cleanPlan: QboPlan = {
    resource: 'invoices',
    source: 'qbo-csv',
    totalRows: 1,
    validRows: 1,
    errorRows: 0,
    columns: { date: 'Date', customer: 'Customer', openBalance: 'Open balance' },
    rows: [
      {
        row: 6,
        key: '1042',
        action: 'create',
        entityId: null,
        errors: [],
        warnings: [],
        data: { contactName: 'Maple Row Bakery', openCents: 84000 },
      },
    ],
  };

  beforeEach(() => {
    resetAbilities();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
    stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/tie-out/context'
        ? { body: { conversion_date: '2025-12-31' } }
        : undefined,
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
    resetAbilities();
  });

  it('prefills the conversion date and returns to Check with fresh rows when rows changed', async () => {
    const dryRun = vi.spyOn(qboImportApi, 'dryRun').mockResolvedValue(cleanPlan);
    vi.spyOn(qboImportApi, 'commit').mockRejectedValue(
      new QboImportError(new ApiError('1 of 1 rows have errors.', 400), 'IMPORT_VALIDATION_FAILED', {
        totalRows: 1,
        validRows: 0,
        errorRows: 1,
        rows: [
          {
            ...cleanPlan.rows[0],
            action: null,
            errors: [{ code: 'INVOICE_NUMBER_EXISTS', message: 'Number used.', field: 'num' }],
          },
        ],
      }),
    );
    const user = userEvent.setup();
    renderWizard('invoices');
    await waitFor(() => expect(screen.getByLabelText('Conversion date')).toHaveValue('2025-12-31'));
    expect(screen.queryByText('Sample data')).not.toBeInTheDocument();
    await uploadAndCheck(user, 'Open invoices file');
    expect(dryRun).toHaveBeenCalledWith(
      'invoices',
      expect.objectContaining({ conversionDate: '2025-12-31' }),
    );

    await user.click(await screen.findByRole('button', { name: 'Import 1 row' }));
    expect(
      await screen.findByText('Some rows changed since you checked the file. Review them and import again.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/No\.: This number is already used/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 0 rows' })).toBeDisabled();
  });

  it('shows the role message on 403 and the partial-save note when a commit fails mid-way', async () => {
    const dryRun = vi
      .spyOn(qboImportApi, 'dryRun')
      .mockRejectedValueOnce(new QboImportError(new ApiError('Forbidden', 403), '', null))
      .mockResolvedValue(cleanPlan);
    vi.spyOn(qboImportApi, 'commit').mockRejectedValue(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    renderWizard('invoices');
    await waitFor(() => expect(screen.getByLabelText('Conversion date')).toHaveValue('2025-12-31'));
    await uploadAndCheck(user, 'Open invoices file');
    expect(await screen.findByText("Your role doesn't allow this import.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check file' }));
    await user.click(await screen.findByRole('button', { name: 'Import 1 row' }));
    expect(
      await screen.findByText(/Some rows may already be saved\. Re-running the same file is safe/),
    ).toBeInTheDocument();
    expect(dryRun).toHaveBeenCalledTimes(2);
  });
});
