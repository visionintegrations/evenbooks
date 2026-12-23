import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/api/errors';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine, type Route } from '@/test/stub-engine';
import { SystemPage } from './SystemPage';
import { adminErrorMessage, confirmTextOf, heldSentence } from './system-logic';

const err = (status: number, type: string) => ({
  status,
  body: { errors: [{ statusCode: status, type, message: 'x' }] },
});

const company = (id: number, name: string | null, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  created_at: '2026-11-01T10:00:00Z',
  member_count: 2,
  last_sign_in_at: null,
  state: 'active',
  suspension: null,
  held_events: { waiting: 0, failed: 0 },
  ...extra,
});

const creation = (extra: Record<string, unknown> = {}) => ({
  state: 'open',
  setting: 'open',
  forced_by_env: false,
  has_exceptions: false,
  ...extra,
});

const fb = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  kind: 'problem',
  message: `Message ${id}`,
  page: '/invoices',
  app_version: '1.0.0',
  company_id: 1,
  user_id: 5,
  state: 'failed',
  attempts: 5,
  last_error: 'github_401',
  issue_number: null,
  reference: `ref-${id}`,
  can_resend: true,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
  sent_at: null,
  ...extra,
});

const mailBody = (extra: Record<string, unknown> = {}) => ({
  configured: true,
  host: 'smtp.example.test',
  port: 587,
  secure: false,
  from_domain: 'example.test',
  failures: [],
  ...extra,
});

/** Every system call answers; `over` replaces any of them (a path, or `METHOD path`). */
function engine(over: Record<string, Route> = {}) {
  const base: Record<string, Route> = {
    'GET /api/ob/system/companies': () => ({
      body: { companies: [company(1, 'Birch Cafe'), company(2, null)] },
    }),
    'GET /api/ob/system/status': () => ({
      body: {
        version: '1.0.0',
        migrations: { state: 'up_to_date', applied_count: 1, pending_count: 0 },
        last_backup: { result: 'unknown', finished_at: null, size_bytes: null },
      },
    }),
    'GET /api/ob/system/company-creation': () => ({ body: creation() }),
    'GET /api/ob/system/feedback': () => ({
      body: { sending_configured: true, feedback: [], page: 1, page_size: 25, total: 0 },
    }),
    'GET /api/ob/system/mail': () => ({ body: mailBody() }),
    'GET /api/ob/system/people': () => ({ body: { people: [] } }),
  };
  const routes = { ...base, ...over };
  return stubEngine((req, body) => {
    const r = routes[`${req.method} ${new URL(req.url).pathname}`];
    return r ? r(req, body) : undefined;
  });
}

const open = () => renderRoute(SystemPage, { routePath: '/system' });

describe('System page: company creation', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'op@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('shows open, and closes it with a reason', async () => {
    const user = userEvent.setup();
    const calls = engine({
      'PUT /api/ob/system/company-creation': () => ({
        body: creation({ state: 'closed', setting: 'closed' }),
      }),
    });
    open();
    const section = (await screen.findByRole('heading', { name: 'Company creation' })).closest('section')!;
    expect(await within(section).findByText('Open')).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: 'Close company creation' }));
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Close company creation' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/Reason/), 'Pausing sign-ups');
    await user.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
      state: 'closed',
      reason: 'Pausing sign-ups',
    });
    expect(within(section).getByText('Closed')).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Open company creation' })).toBeEnabled();
  });

  it('shows a server-setting override and does not let it be opened here', async () => {
    engine({
      'GET /api/ob/system/company-creation': () => ({
        body: creation({ state: 'closed', setting: 'open', forced_by_env: true, has_exceptions: true }),
      }),
    });
    open();
    expect(await screen.findByText(/SIGNUP_DISABLED=true/)).toBeInTheDocument();
    expect(screen.getByText(/still let in/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open company creation' })).toBeDisabled();
  });

  it('says plainly when the setting cannot be read', async () => {
    engine({
      'GET /api/ob/system/company-creation': () => ({
        body: creation({ state: 'closed', setting: 'unknown' }),
      }),
    });
    open();
    expect(await screen.findByText(/can’t read this setting/)).toBeInTheDocument();
  });

  it('shows a refusal inside the dialog', async () => {
    const user = userEvent.setup();
    engine({ 'PUT /api/ob/system/company-creation': () => err(409, 'FORCED_BY_ENV') });
    open();
    await user.click(await screen.findByRole('button', { name: 'Close company creation' }));
    await user.type(screen.getByLabelText(/Reason/), 'x');
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Close company creation' }),
    );
    expect(
      await within(screen.getByRole('dialog')).findByText(/keep company creation closed/),
    ).toBeInTheDocument();
  });

  it('shows an error with retry when the state cannot be loaded', async () => {
    engine({ 'GET /api/ob/system/company-creation': () => ({ status: 500, body: { message: 'boom' } }) });
    open();
    const section = (await screen.findByRole('heading', { name: 'Company creation' })).closest('section')!;
    expect(await within(section).findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('System page: suspend and reactivate', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'op@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('needs a reason and the exact name, then suspends', async () => {
    const user = userEvent.setup();
    const calls = engine({
      'PUT /api/ob/system/companies/1/suspend': () => ({
        body: { id: 1, suspension: { suspended_at: '2026-12-02T00:00:00Z', reason: 'Unpaid' } },
      }),
    });
    open();
    await user.click(await screen.findByRole('button', { name: 'Suspend Birch Cafe' }));
    const dialog = screen.getByRole('dialog');
    const go = within(dialog).getByRole('button', { name: 'Suspend company' });
    await user.type(within(dialog).getByLabelText(/Reason/), 'Unpaid');
    await user.type(within(dialog).getByLabelText(/company name/), 'birch cafe');
    expect(go).toBeDisabled();
    await user.clear(within(dialog).getByLabelText(/company name/));
    await user.type(within(dialog).getByLabelText(/company name/), 'Birch Cafe');
    await user.click(go);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ reason: 'Unpaid', confirm: 'Birch Cafe' });
    // The People section shows company states, so it is read again.
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/ob/system/people')).toHaveLength(2));
  });

  it('asks for the id when a company has no name', async () => {
    const user = userEvent.setup();
    engine();
    open();
    await user.click(await screen.findByRole('button', { name: 'Suspend Company 2' }));
    expect(screen.getByLabelText(/type its id/)).toBeInTheDocument();
    expect(confirmTextOf({ id: 2, name: null })).toBe('2');
  });

  it('shows the feature as unavailable once the server says suspending is off', async () => {
    const user = userEvent.setup();
    engine({ 'PUT /api/ob/system/companies/1/suspend': () => err(409, 'SUSPEND_DISABLED') });
    open();
    await user.click(await screen.findByRole('button', { name: 'Suspend Birch Cafe' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Reason/), 'x');
    await user.type(within(dialog).getByLabelText(/company name/), 'Birch Cafe');
    await user.click(within(dialog).getByRole('button', { name: 'Suspend company' }));
    expect(await within(dialog).findByText(/turned off in the server settings/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('status')).toHaveTextContent(/isn’t available here/);
    expect(screen.getByRole('button', { name: 'Suspend Birch Cafe' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Suspend Company 2' })).toBeDisabled();
  });

  it('says OWN_COMPANY in plain words', async () => {
    const user = userEvent.setup();
    engine({ 'PUT /api/ob/system/companies/1/suspend': () => err(409, 'OWN_COMPANY') });
    open();
    await user.click(await screen.findByRole('button', { name: 'Suspend Birch Cafe' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Reason/), 'x');
    await user.type(within(dialog).getByLabelText(/company name/), 'Birch Cafe');
    await user.click(within(dialog).getByRole('button', { name: 'Suspend company' }));
    expect(await within(dialog).findByText(/signed in to/)).toBeInTheDocument();
  });

  it('reactivates a suspended company and shows what was held', async () => {
    const user = userEvent.setup();
    const calls = engine({
      'GET /api/ob/system/companies': () => ({
        body: {
          companies: [
            company(1, 'Birch Cafe', {
              suspension: { suspended_at: '2026-12-01T00:00:00Z', reason: 'Unpaid' },
              held_events: { waiting: 3, failed: 1 },
            }),
          ],
        },
      }),
      'PUT /api/ob/system/companies/1/reactivate': () => ({ body: { id: 1, suspension: null } }),
    });
    open();
    const table = await screen.findByRole('table', { name: 'Companies' });
    expect(within(table).getByText('Suspended', { selector: 'span.inline-flex' })).toBeInTheDocument();
    // One state chip only: a suspended company is not also "Active".
    expect(within(table).queryByText('Active')).not.toBeInTheDocument();
    expect(within(table).queryByRole('button', { name: /^Suspend/ })).toBeNull();
    await user.click(within(table).getByRole('button', { name: 'Reactivate Birch Cafe' }));
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByText(/3 payment or bank notices waiting and 1 that could not be applied yet/),
    ).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/Reason/), 'Paid');
    await user.type(within(dialog).getByLabelText(/company name/), 'Birch Cafe');
    await user.click(within(dialog).getByRole('button', { name: 'Reactivate company' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.path.endsWith('/reactivate'))?.body).toEqual({
      reason: 'Paid',
      confirm: 'Birch Cafe',
    });
  });

  it('after a rename shows the new name, clears the typed name and stays on the same company', async () => {
    const user = userEvent.setup();
    let name = 'Birch Cafe';
    const calls = engine({
      'GET /api/ob/system/companies': () => ({ body: { companies: [company(1, name), company(2, null)] } }),
      'PUT /api/ob/system/companies/1/suspend': (_req, body) =>
        (body as { confirm: string }).confirm === name
          ? { body: { id: 1, suspension: { suspended_at: '2026-12-02T00:00:00Z', reason: 'x' } } }
          : err(400, 'CONFIRMATION_MISMATCH'),
    });
    open();
    await user.click(await screen.findByRole('button', { name: 'Suspend Birch Cafe' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Reason/), 'x');
    await user.type(within(dialog).getByLabelText(/company name/), 'Birch Cafe');
    name = 'Birch Bakery';
    await user.click(within(dialog).getByRole('button', { name: 'Suspend company' }));
    expect(await within(dialog).findByText(/doesn’t match/)).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByText('Birch Bakery')).toBeInTheDocument());
    expect(within(dialog).getByLabelText(/company name/)).toHaveValue('');
    await user.type(within(dialog).getByLabelText(/company name/), 'Birch Bakery');
    await user.click(within(dialog).getByRole('button', { name: 'Suspend company' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts.map((c) => c.path)).toEqual(Array(2).fill('/api/ob/system/companies/1/suspend'));
  });

  it('words held counts and refusal codes', () => {
    expect(heldSentence({ waiting: 0, failed: 0 })).toBeNull();
    expect(heldSentence({ waiting: 1, failed: 0 })).toMatch(/1 payment or bank notice waiting\./);
    expect(adminErrorMessage(new ApiError('x', 409, ['CONFIRMATION_MISMATCH']))).toMatch(/exactly/);
    expect(adminErrorMessage(new ApiError('Plain', 500))).toBe('Plain');
  });
});

describe('System page: feedback', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'op@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });
  const page = (feedback: unknown[], extra: Record<string, unknown> = {}) => ({
    body: { sending_configured: true, feedback, page: 1, page_size: 25, total: feedback.length, ...extra },
  });

  it('says so when there is none, and when loading fails', async () => {
    engine();
    open();
    expect(await screen.findByText('No feedback yet.')).toBeInTheDocument();
  });

  it('shows an error with retry', async () => {
    engine({ 'GET /api/ob/system/feedback': () => ({ status: 500, body: { message: 'boom' } }) });
    open();
    const section = (await screen.findByRole('heading', { name: 'Feedback' })).closest('section')!;
    expect(await within(section).findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('lists with status and resends a failed message with its attempts', async () => {
    const user = userEvent.setup();
    const calls = engine({
      'GET /api/ob/system/feedback': () =>
        page([fb(7), fb(8, { state: 'sent', can_resend: false, issue_number: 42, attempts: 1 })]),
      'POST /api/ob/system/feedback/7/resend': () => ({ body: { id: 7, state: 'pending', queued: true } }),
    });
    open();
    const table = await screen.findByRole('table', { name: 'Feedback' });
    expect(within(table).getByText('Failed')).toBeInTheDocument();
    expect(within(table).getByText('Issue #42')).toBeInTheDocument();
    expect(within(table).getAllByRole('button', { name: /Resend/ })).toHaveLength(1);
    await user.click(within(table).getByRole('button', { name: 'Resend feedback 7' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resend' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ attempts: 5 });
  });

  it('makes the operator check GitHub first for an unsure message', async () => {
    const user = userEvent.setup();
    const calls = engine({
      'GET /api/ob/system/feedback': () => page([fb(9, { state: 'unknown' })]),
      'POST /api/ob/system/feedback/9/resend': () => ({ body: { id: 9, state: 'pending', queued: false } }),
    });
    open();
    await user.click(await screen.findByRole('button', { name: 'Resend feedback 9' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('ref-9')).toBeInTheDocument();
    const go = within(dialog).getByRole('button', { name: 'Resend' });
    expect(go).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(go);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ attempts: 5, checked: true });
  });

  it('shows a changed list as a refusal', async () => {
    const user = userEvent.setup();
    engine({
      'GET /api/ob/system/feedback': () => page([fb(7)]),
      'POST /api/ob/system/feedback/7/resend': () => err(409, 'FEEDBACK_CHANGED'),
    });
    open();
    await user.click(await screen.findByRole('button', { name: 'Resend feedback 7' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resend' }));
    expect(
      await within(screen.getByRole('dialog')).findByText(/sent again since you loaded/),
    ).toBeInTheDocument();
  });

  it('uses the refreshed row after a changed refusal: new attempts, and the tick is asked for again', async () => {
    const user = userEvent.setup();
    let row = fb(9, { state: 'unknown', attempts: 5 });
    const calls = engine({
      'GET /api/ob/system/feedback': () => page([row]),
      'POST /api/ob/system/feedback/9/resend': (_req, body) =>
        (body as { attempts: number }).attempts === row.attempts
          ? { body: { id: 9, state: 'pending', queued: true } }
          : err(409, 'FEEDBACK_CHANGED'),
    });
    open();
    await user.click(await screen.findByRole('button', { name: 'Resend feedback 9' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox'));
    row = { ...row, attempts: 6 };
    await user.click(within(dialog).getByRole('button', { name: 'Resend' }));
    expect(await within(dialog).findByText(/sent again since you loaded/)).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('checkbox')).not.toBeChecked());
    expect(within(dialog).getByRole('button', { name: 'Resend' })).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: 'Resend' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const posts = calls.filter((c) => c.method === 'POST').map((c) => c.body);
    expect(posts).toEqual([
      { attempts: 5, checked: true },
      { attempts: 6, checked: true },
    ]);
  });

  it('turns resend off while GitHub sending is not set up', async () => {
    engine({ 'GET /api/ob/system/feedback': () => page([fb(7)], { sending_configured: false }) });
    open();
    expect(await screen.findByText(/isn’t set up on this server/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend feedback 7' })).toBeDisabled();
  });
});

describe('System page: mail', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'op@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });
  const mailSection = async () => (await screen.findByRole('heading', { name: 'Email' })).closest('section')!;

  it('shows the setup and recent failures in plain words', async () => {
    engine({
      'GET /api/ob/system/mail': () => ({
        body: mailBody({
          failures: [
            {
              failed_at: '2026-12-01T10:00:00Z',
              error_code: 'MAIL_TLS_FAILED',
              smtp_status: null,
              recipient_domain: 'a.test',
            },
            {
              failed_at: '2026-12-01T09:00:00Z',
              error_code: 'MAIL_LOGIN_FAILED',
              smtp_status: 535,
              recipient_domain: null,
            },
          ],
        }),
      }),
    });
    open();
    const section = await mailSection();
    expect(await within(section).findByText('smtp.example.test:587, plain connection')).toBeInTheDocument();
    const table = within(section).getByRole('table', { name: 'Recent mail failures' });
    expect(within(table).getByText(/No secure connection to the mail server/)).toBeInTheDocument();
    expect(within(table).getByText('535')).toBeInTheDocument();
  });

  it('says email is not set up and disables the test', async () => {
    engine({
      'GET /api/ob/system/mail': () => ({ body: mailBody({ configured: false, host: null, port: null }) }),
    });
    open();
    const section = await mailSection();
    expect(await within(section).findByText(/MAIL_HOST is empty/)).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Send a test message to me' })).toBeDisabled();
    expect(within(section).getByText('No failed emails recorded.')).toBeInTheDocument();
  });

  it('sends a test message', async () => {
    const user = userEvent.setup();
    const calls = engine({ 'POST /api/ob/system/mail/test': () => ({ body: { sent: true } }) });
    open();
    const section = await mailSection();
    await user.click(await within(section).findByRole('button', { name: 'Send a test message to me' }));
    expect(await within(section).findByText(/Test message sent/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/ob/system/mail/test')).toBe(true);
  });

  it.each([
    ['MAIL_TLS_FAILED', 422, /Check MAIL_SECURE and the port/],
    ['TOO_MANY_TESTS', 429, /three test messages in this 10-minute window/],
    ['MAIL_LOGIN_FAILED', 422, /user name or password/],
    ['LIMIT_UNAVAILABLE', 503, /Redis can’t be reached/],
  ])('says %s in plain words', async (code, status, text) => {
    const user = userEvent.setup();
    engine({ 'POST /api/ob/system/mail/test': () => err(status, code) });
    open();
    const section = await mailSection();
    await user.click(await within(section).findByRole('button', { name: 'Send a test message to me' }));
    expect(await within(section).findByRole('alert')).toHaveTextContent(text);
  });

  it('shows an error with retry when mail cannot be loaded', async () => {
    engine({ 'GET /api/ob/system/mail': () => ({ status: 500, body: { message: 'boom' } }) });
    open();
    const section = await mailSection();
    expect(await within(section).findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('System page: program name', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'op@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  const setting = (name: string, isDefault: boolean) => ({
    name,
    is_default: isDefault,
    default_name: 'Evenbooks',
  });

  it('saves the new name with a reason', async () => {
    const user = userEvent.setup();
    const calls = engine({
      'GET /api/ob/system/app-name': () => ({ body: setting('Evenbooks', true) }),
      'PUT /api/ob/system/app-name': () => ({ body: setting('Acme Books & Co', false) }),
    });
    open();
    const section = (await screen.findByRole('heading', { name: 'Program name' })).closest('section')!;
    const input = await within(section).findByLabelText('Name');
    await user.clear(input);
    await user.type(input, 'Acme Books & Co');
    await user.click(within(section).getByRole('button', { name: 'Save name' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Reason/), 'Rebrand');
    await user.click(within(dialog).getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
      name: 'Acme Books & Co',
      reason: 'Rebrand',
    });
    expect(within(section).getByRole('button', { name: 'Use the default' })).toBeEnabled();
  });

  it('goes back to the default with a null name', async () => {
    const user = userEvent.setup();
    const calls = engine({
      'GET /api/ob/system/app-name': () => ({ body: setting('Acme Books', false) }),
      'PUT /api/ob/system/app-name': () => ({ body: setting('Evenbooks', true) }),
    });
    open();
    const section = (await screen.findByRole('heading', { name: 'Program name' })).closest('section')!;
    await user.click(await within(section).findByRole('button', { name: 'Use the default' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Reason/), 'Back to default');
    await user.click(within(dialog).getByRole('button', { name: 'Use the default' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ name: null, reason: 'Back to default' });
    expect(within(section).getByRole('button', { name: 'Use the default' })).toBeDisabled();
    expect(within(section).getByLabelText('Name')).toHaveValue('Evenbooks');
  });

  it('shows an error for an invalid name and does not allow saving it', async () => {
    const user = userEvent.setup();
    engine({ 'GET /api/ob/system/app-name': () => ({ body: setting('Evenbooks', true) }) });
    open();
    const section = (await screen.findByRole('heading', { name: 'Program name' })).closest('section')!;
    const input = await within(section).findByLabelText('Name');
    await user.clear(input);
    await user.type(input, 'Bad <Name>');
    expect(within(section).getByText(/Use no < or >/)).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Save name' })).toBeDisabled();
    await user.clear(input);
    expect(within(section).getByText('Enter a name.')).toBeInTheDocument();
  });

  it('refuses emoji and invisible characters', async () => {
    const { checkAppName } = await import('./AppNameSection');
    expect(checkAppName('Books \u{1F4D8}')).toMatch(/emoji/);
    expect(checkAppName('Bo\u200boks')).toMatch(/invisible/);
    expect(checkAppName('Bo\u202eoks')).toMatch(/invisible/);
    expect(checkAppName('Caf\u00e9 Books')).toBeNull();
  });
});
