import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEMO_SESSION, setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { OpeningBalancesPage } from './OpeningBalancesPage';
import { resetOpeningBalancesSample } from './mocks';
import { resetAbilities } from '@/data/engine/abilities';

const ACCOUNTS = [
  { id: 1, name: 'Checking', account_type: 'bank', active: true },
  { id: 2, name: 'Savings', account_type: 'bank', active: true },
  { id: 3, name: 'Opening Balance Equity', account_type: 'equity', active: true },
  { id: 4, name: 'Visa', account_type: 'credit-card', active: true },
  { id: 5, name: 'Loan', account_type: 'long-term-liability', active: true },
  { id: 6, name: 'Accounts Receivable (A/R)', account_type: 'accounts-receivable', active: true },
  { id: 7, name: 'Rent', account_type: 'expense', active: true },
];

const basePreview = {
  conversion_date: '2025-12-31',
  source: 'qbo-csv',
  journal_id: null,
  tb_mode: false,
  lines: [
    { account_id: 1, account_name: 'Checking', debit: 10000, credit: 0 },
    { account_id: 4, account_name: 'Visa', debit: 0, credit: 800 },
    { account_id: 3, account_name: 'Opening Balance Equity', debit: 0, credit: 9200 },
  ],
  total_debit: 10000,
  total_credit: 10000,
  opening_balance_equity: 9200,
  expected_opening_balance_equity_balance: 9200,
  skipped: [],
  conflicts: { count: 0, earliest_date: null, types: [] },
  errors: [],
  warnings: [],
};

interface Opts {
  preview?: Record<string, unknown>;
  probeJournalId?: number | null;
  closingDate?: string | null;
  abilities?: { subject: string; action: string }[];
  post?: (body: Record<string, unknown>, req: Request) => { status?: number; body: unknown };
}

function engine(o: Opts = {}) {
  const posts: { body: Record<string, unknown>; headers: Headers }[] = [];
  const calls = stubEngine((req, body) => {
    const u = new URL(req.url);
    const p = `${req.method} ${u.pathname}`;
    if (p === 'GET /api/accounts')
      return { body: { accounts: u.searchParams.get('only_inactive') ? [] : ACCOUNTS } };
    if (p === 'GET /api/dashboard/boot')
      return {
        body: {
          abilities: o.abilities ?? [
            { subject: 'ManualJournal', action: 'Create' },
            { subject: 'ManualJournal', action: 'Edit' },
          ],
        },
      };
    if (p === 'GET /api/closing-date')
      return { body: { data: { closing_date: o.closingDate ?? null, mode: 'warn', has_password: false } } };
    if (p === 'POST /api/ob/migration/opening-balances/dry-run') {
      const b = body as { lines: unknown[] };
      if (!b.lines.length)
        return { body: { ...basePreview, lines: [], journal_id: o.probeJournalId ?? null } };
      return { body: { ...basePreview, ...o.preview } };
    }
    if (p === 'POST /api/ob/migration/opening-balances') {
      posts.push({ body: body as Record<string, unknown>, headers: req.headers });
      return (
        o.post?.(body as Record<string, unknown>, req) ?? {
          body: {
            ...basePreview,
            ...o.preview,
            journal_id: 77,
            posted: true,
            created: true,
            previous_journal_id: null,
          },
        }
      );
    }
    if (p === 'GET /api/manual-journals/77')
      return {
        body: {
          id: 77,
          date: '2025-06-30',
          entries: [
            { index: 1, account_id: 1, debit: 500, credit: 0 },
            { index: 2, account_id: 3, debit: 0, credit: 500 },
          ],
        },
      };
    return undefined;
  });
  return { calls, posts };
}

const render = () => renderRoute(() => <OpeningBalancesPage />, { routePath: '/migration/opening-balances' });

async function pick(user: ReturnType<typeof userEvent.setup>, label: string, text: string) {
  const box = screen.getByRole('combobox', { name: label });
  await user.click(box);
  await user.type(box, `${text}{Enter}`);
}

async function enterExample(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Next' }));
  await pick(user, 'Account, line 1', 'Checking');
  await user.type(screen.getByRole('textbox', { name: 'Debits, line 1' }), '10000');
  await pick(user, 'Account, line 2', 'Visa');
  await user.type(screen.getByRole('textbox', { name: 'Credits, line 2' }), '800');
}

describe('OpeningBalancesPage', () => {
  beforeEach(() => setSession({ mode: 'api', token: 't', organizationId: 'o', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
    resetOpeningBalancesSample();
    resetAbilities();
  });

  it('walks Date → Balances → Review → Done and posts only on the last click', async () => {
    const user = userEvent.setup();
    const { posts } = engine();
    render();
    const date = (await screen.findByLabelText('Opening balances as of')) as HTMLInputElement;
    expect(date.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    fireEvent.change(date, { target: { value: '2025-12-31' } });
    await enterExample(user);
    expect(screen.getByTestId('ob-difference')).toHaveTextContent(
      'Opening Balance Equity will be credited $9,200.00',
    );
    // The account picker lists balance-sheet accounts only.
    await user.click(screen.getByRole('combobox', { name: 'Account, line 3' }));
    const list = screen.getByRole('listbox', { name: 'Account, line 3' });
    expect(within(list).queryByText('Rent')).toBeNull();
    expect(within(list).getByText('Savings')).toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByTestId('ob-review-obe')).toHaveTextContent('$9,200.00 credit');
    expect(screen.getByText('Difference')).toBeInTheDocument();
    expect(posts).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Post opening balances' }));
    expect(await screen.findByText('Opening balances posted')).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({
      conversion_date: '2025-12-31',
      lines: [
        { account_id: 1, debit: 10000, credit: 0 },
        { account_id: 4, debit: 0, credit: 800 },
      ],
    });
    expect(screen.getByRole('link', { name: 'View journal entry' })).toHaveAttribute(
      'href',
      '/journal-entries/77',
    );
  });

  it('shows the engine figures in review, not the grid arithmetic', async () => {
    const user = userEvent.setup();
    engine({ preview: { opening_balance_equity: 1234.56, total_debit: 5, total_credit: 5 } });
    render();
    await enterExample(user);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByTestId('ob-review-obe')).toHaveTextContent('$1,234.56 credit');
    expect(screen.getByTestId('ob-review-debits')).toHaveTextContent('$5.00');
  });

  it('blocks Next in trial-balance mode until debits equal credits', async () => {
    const user = userEvent.setup();
    engine();
    render();
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    await pick(user, 'Account, line 1', 'Checking');
    await user.type(screen.getByRole('textbox', { name: 'Debits, line 1' }), '100');
    await pick(user, 'Account, line 2', 'Opening Balance');
    await user.type(screen.getByRole('textbox', { name: 'Credits, line 2' }), '60');
    expect(screen.getByTestId('ob-difference')).toHaveTextContent('Out of balance by $40.00');
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    await user.clear(screen.getByRole('textbox', { name: 'Credits, line 2' }));
    await user.type(screen.getByRole('textbox', { name: 'Credits, line 2' }), '100');
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
  });

  it('maps engine errors to grid rows and Back highlights the row', async () => {
    const user = userEvent.setup();
    engine({
      preview: { errors: [{ code: 'ACCOUNT_NOT_BALANCE_SHEET', message: '"Visa" is wrong.', line: 1 }] },
    });
    render();
    await enterExample(user);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText(/Line 2: "Visa" is wrong\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Post opening balances' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Go to line 2' }));
    expect(screen.getByTestId('ob-row-1')).toHaveClass('bg-warning-soft');
  });

  it('needs the tick-box before posting over earlier transactions, then sends force', async () => {
    const user = userEvent.setup();
    const { posts } = engine({
      preview: { conflicts: { count: 2, earliest_date: '2025-11-03', types: ['Expense', 'SaleInvoice'] } },
    });
    render();
    await enterExample(user);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByTestId('ob-conflicts')).toHaveTextContent('2 transactions are already dated');
    expect(screen.getByTestId('ob-conflicts')).toHaveTextContent('Expense, Sale invoice');
    await user.click(screen.getByRole('button', { name: 'Post opening balances' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Post anyway' });
    expect(confirm).toBeDisabled();
    expect(posts).toHaveLength(0);
    await user.click(within(dialog).getByRole('checkbox', { name: /I understand, post anyway/ }));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(await screen.findByText('Opening balances posted')).toBeInTheDocument();
    expect(posts[0]!.body).toMatchObject({ force: true });
  });

  it('uses the same confirmation for an A/R / A/P difference', async () => {
    const user = userEvent.setup();
    const { posts } = engine({
      preview: {
        skipped: [{ account_id: 6, account_name: 'Accounts Receivable (A/R)', provided: 300, imported: 250 }],
        errors: [{ code: 'AR_AP_MISMATCH', message: 'A/R differs.', line: 2 }],
      },
    });
    render();
    await enterExample(user);
    await pick(user, 'Account, line 3', 'Accounts Rec');
    expect(screen.getByText(/Checked against your imported open invoices, not posted/)).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Debits, line 3' }), '300');
    // A/R is never posted, so it doesn't move the Opening Balance Equity difference.
    expect(screen.getByTestId('ob-difference')).toHaveTextContent(
      'Opening Balance Equity will be credited $9,200.00',
    );
    await user.click(screen.getByRole('button', { name: 'Next' }));
    const table = await screen.findByRole('table', { name: 'A/R and A/P check' });
    expect(within(table).getByText('$50.00 Dr')).toBeInTheDocument();
    // A difference you can post over is not listed as something to fix first.
    expect(screen.queryByText('Fix these before posting')).toBeNull();
    expect(screen.getByTestId('ob-confirmable')).toHaveTextContent('Line 3: A/R differs.');
    expect(screen.getByRole('button', { name: 'Post opening balances' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Post opening balances' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('doesn’t match the open invoices or bills');
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: 'Post anyway' }));
    await screen.findByText('Opening balances posted');
    expect(posts[0]!.body).toMatchObject({ force: true });
  });

  it('starts the confirmation unticked again after a forced post fails', async () => {
    const user = userEvent.setup();
    const { posts } = engine({
      preview: { conflicts: { count: 1, earliest_date: '2025-11-03', types: ['Expense'] } },
      post: () => ({
        status: 400,
        body: { errors: [{ statusCode: 400, type: 'CLOSING_DATE_WARNING', message: 'x' }] },
      }),
    });
    render();
    await enterExample(user);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Post opening balances' }));
    let dialog = await screen.findByRole('dialog', { name: 'Post opening balances anyway?' });
    await user.click(within(dialog).getByRole('checkbox', { name: /I understand, post anyway/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Post anyway' }));
    const closing = await screen.findByRole('dialog', { name: 'The books are closed for this date' });
    expect(posts).toHaveLength(1);
    await user.click(within(closing).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Post opening balances' }));
    dialog = await screen.findByRole('dialog', { name: 'Post opening balances anyway?' });
    expect(within(dialog).getByRole('checkbox', { name: /I understand, post anyway/ })).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Post anyway' })).toBeDisabled();
    expect(posts).toHaveLength(1);
  });

  it('warns about the closing date on step 1 and retries with the acknowledge header', async () => {
    const user = userEvent.setup();
    const { posts } = engine({
      closingDate: '2099-01-01',
      post: (_b, req) =>
        req.headers.get('x-closing-date-acknowledge') === 'true'
          ? {
              body: {
                ...basePreview,
                journal_id: 77,
                posted: true,
                created: true,
                previous_journal_id: null,
              },
            }
          : {
              status: 400,
              body: { errors: [{ statusCode: 400, type: 'CLOSING_DATE_WARNING', message: 'x' }] },
            },
    });
    render();
    expect(await screen.findByText(/The books are closed through/)).toBeInTheDocument();
    await enterExample(user);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Post opening balances' }));
    const dialog = await screen.findByRole('dialog', { name: 'The books are closed for this date' });
    await user.click(within(dialog).getByRole('button', { name: 'Post anyway' }));
    await screen.findByText('Opening balances posted');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.headers.get('x-closing-date-acknowledge')).toBe('true');
  });

  it('asks for the closing-date password and retries with it', async () => {
    const user = userEvent.setup();
    const { posts } = engine({
      post: (_b, req) => {
        const pw = req.headers.get('x-closing-date-password');
        if (pw === 'right')
          return {
            body: { ...basePreview, journal_id: 77, posted: true, created: true, previous_journal_id: null },
          };
        const type = pw ? 'CLOSING_DATE_PASSWORD_INVALID' : 'CLOSING_DATE_PASSWORD_REQUIRED';
        return { status: 403, body: { errors: [{ statusCode: 403, type, message: 'x' }] } };
      },
    });
    render();
    await enterExample(user);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Post opening balances' }));
    let dialog = await screen.findByRole('dialog', { name: 'Closing date password' });
    await user.type(within(dialog).getByLabelText('Password'), 'wrong');
    await user.click(within(dialog).getByRole('button', { name: 'Post' }));
    dialog = await screen.findByRole('dialog', { name: 'Closing date password' });
    expect(await within(dialog).findByText('That password is not right.')).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText('Password'));
    await user.type(within(dialog).getByLabelText('Password'), 'right');
    await user.click(within(dialog).getByRole('button', { name: 'Post' }));
    await screen.findByText('Opening balances posted');
    expect(posts.map((p) => p.headers.get('x-closing-date-password'))).toEqual([null, 'wrong', 'right']);
  });

  it('shows a clear error when the date is hard-locked', async () => {
    const user = userEvent.setup();
    engine({
      post: () => ({
        status: 400,
        body: { errors: [{ statusCode: 400, type: 'TRANSACTIONS_DATE_LOCKED', message: 'locked' }] },
      }),
    });
    render();
    await enterExample(user);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Post opening balances' }));
    expect(await screen.findByText(/Pick a later conversion date/)).toBeInTheDocument();
  });

  it('shows the replace banner, pre-fills from the posted journal and reads Replace', async () => {
    const user = userEvent.setup();
    engine({ probeJournalId: 77 });
    render();
    expect(await screen.findByText(/Opening balances were already posted/)).toBeInTheDocument();
    expect((screen.getByLabelText('Opening balances as of') as HTMLInputElement).value).toBe('2025-06-30');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('combobox', { name: 'Account, line 1' })).toHaveValue('Checking');
    expect(screen.getByRole('textbox', { name: 'Debits, line 1' })).toHaveValue('500.00');
    expect(screen.getByRole('combobox', { name: 'Account, line 2' })).toHaveValue('Opening Balance Equity');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('button', { name: 'Replace opening balances' })).toBeInTheDocument();
  });

  it('shows the permission panel and no form without ManualJournal Create + Edit', async () => {
    const { calls } = engine({ abilities: [{ subject: 'ManualJournal', action: 'View' }] });
    render();
    expect(
      await screen.findByText('You need permission to create and edit journal entries'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Opening balances as of')).toBeNull();
    await waitFor(() => expect(calls.some((c) => c.path.includes('opening-balances'))).toBe(false));
  });

  it('runs on sample data without the server', async () => {
    setSession(DEMO_SESSION);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const user = userEvent.setup();
    render();
    expect(await screen.findByText('Sample data')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    await pick(user, 'Account, line 1', 'Business Checking');
    await user.type(screen.getByRole('textbox', { name: 'Debits, line 1' }), '1000');
    await pick(user, 'Account, line 2', 'Company Card');
    await user.type(screen.getByRole('textbox', { name: 'Credits, line 2' }), '250');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByTestId('ob-review-obe')).toHaveTextContent('$750.00 credit');
    await user.click(screen.getByRole('button', { name: 'Post opening balances' }));
    expect(
      await screen.findByText(/nothing was sent to the server/, {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
