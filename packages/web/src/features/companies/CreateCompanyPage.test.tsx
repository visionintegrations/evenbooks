import { Fragment } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEMO_SESSION, getSession, NEW_COMPANY_JOB_KEY, setSession, useSession } from '@/lib/auth/session';
import { SETUP_TIMING } from '@/features/onboarding/setup-logic';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { CreateCompanyPage } from './CreateCompanyPage';
import {
  newCompanyOwner,
  READY_ENTRY_MAX_AGE_MS,
  readNewCompanyJob,
  writeNewCompanyJob,
} from './new-company-logic';

configure({ asyncUtilTimeout: 5000 });

const API = {
  mode: 'api' as const,
  token: 'tok',
  organizationId: 'org-old',
  userId: 9,
  email: 'robin.ash@example.test',
};
const path = (req: Request) => new URL(req.url).pathname;
const renderPage = () => renderRoute(() => <CreateCompanyPage />, { routePath: '/companies/new' });
/** Like the router's CompanyScope: a company switch remounts the page. */
function Keyed() {
  return (
    <Fragment key={useSession()?.organizationId ?? ''}>
      <CreateCompanyPage />
    </Fragment>
  );
}
const renderScoped = () => renderRoute(() => <Keyed />, { routePath: '/companies/new' });
const take = <T,>(q: T[]) => (q.length > 1 ? q.shift()! : q[0]!);

const job = (state: 'waiting' | 'running' | 'completed' | 'failed') => ({
  id: '77',
  progress: 0,
  is_completed: state === 'completed',
  is_running: state === 'running',
  is_waiting: state === 'waiting',
  is_failed: state === 'failed',
});
const row = (ready: boolean) => ({
  organization_id: 'org-new',
  is_ready: ready,
  is_build_running: !ready,
  is_active: true,
  role: 'owner',
  metadata: { name: 'Cedar Hollow Studio', base_currency: 'CAD' },
});
const ROLES = [
  { id: 1, slug: 'admin', name: 'Admin' },
  { id: 2, slug: 'staff', name: 'Staff' },
];
const refusal = (type: string) => ({ status: 400, body: { errors: [{ statusCode: 400, type }] } });

type Answer = { status?: number; body: unknown };
interface Call {
  method: string;
  path: string;
  org: string | null;
}

/** Scripted engine; records the method, path and organization-id of every request. */
function engine(opts: {
  create?: Answer;
  jobs?: Answer[];
  rows?: unknown[][];
  invites?: Answer[];
  rebuild?: Answer;
}) {
  const seen: Call[] = [];
  const calls = stubEngine((req) => {
    const p = path(req);
    seen.push({ method: req.method, path: p, org: req.headers.get('organization-id') });
    if (p === '/api/workspaces' && req.method === 'POST')
      return opts.create ?? { body: { organization_id: 'org-new', job_id: 77 } };
    if (p === '/api/workspaces') return { body: take(opts.rows ?? [[row(true)]]) };
    if (p.startsWith('/api/workspaces/build/')) return take(opts.jobs ?? [{ body: job('completed') }]);
    if (p === '/api/organization/build') return opts.rebuild ?? { body: { data: { job_id: 78 } } };
    if (p === '/api/roles') return { body: ROLES };
    if (p === '/api/invite') return take(opts.invites ?? [{ body: {} }]);
    return undefined;
  });
  return { seen, calls };
}

async function fillForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Business name'), 'Cedar Hollow Studio');
  await user.selectOptions(screen.getByLabelText('Country'), 'CA');
}

describe('<CreateCompanyPage />', () => {
  const saved = { ...SETUP_TIMING };
  beforeAll(() => {
    SETUP_TIMING.pollMs = 0;
  });
  afterAll(() => Object.assign(SETUP_TIMING, saved));
  beforeEach(() => {
    setSession(API);
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('uses the first-time setup fields and validation', async () => {
    const user = userEvent.setup();
    const { seen } = engine({});
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Add a company' })).toBeInTheDocument();
    for (const label of [
      'Business name',
      'Industry (optional)',
      'Country',
      'Home currency',
      'First month of fiscal year',
      'Time zone',
    ])
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(await screen.findByText('Enter your business name')).toBeInTheDocument();
    expect(seen).toEqual([]);
  });

  it.each([
    ['EMAIL_NOT_CONFIRMED', 'Confirm your email before adding a company.'],
    [
      'COMPANY_LIMIT_REACHED',
      'You’ve reached the most companies one sign-in can own here. Ask your administrator.',
    ],
    ['COMPANY_BUILD_IN_PROGRESS', 'Another company is still being set up. Wait for it to finish.'],
  ])('shows the %s refusal on the form', async (code, text) => {
    const user = userEvent.setup();
    engine({ create: refusal(code) });
    renderPage();
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(getSession()?.organizationId).toBe('org-old');
  });

  it('builds the company, switches into it and lets the user skip inviting', async () => {
    const user = userEvent.setup();
    const { seen } = engine({
      jobs: [{ body: job('waiting') }, { body: job('running') }, { body: job('completed') }],
      rows: [[row(true)]],
    });
    const { router } = renderPage();
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(
      await screen.findByRole('heading', { name: 'Invite people to Cedar Hollow Studio' }),
    ).toBeInTheDocument();
    expect(getSession()?.organizationId).toBe('org-new');
    expect(getSession()?.token).toBe('tok');
    expect(sessionStorage.getItem(NEW_COMPANY_JOB_KEY)).toBeNull();
    // The create went to no company in particular: the open one stayed until the switch.
    const create = seen.find((c) => c.method === 'POST' && c.path === '/api/workspaces');
    expect(create?.org).toBe('org-old');
    await user.click(screen.getByRole('button', { name: 'Skip for now' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
  });

  it('the switch into the new company remounts the page, which opens on the invite step', async () => {
    const user = userEvent.setup();
    engine({});
    const { router } = renderScoped();
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(
      await screen.findByRole('heading', { name: 'Invite people to Cedar Hollow Studio' }),
    ).toBeInTheDocument();
    expect(getSession()?.organizationId).toBe('org-new');
    expect(screen.queryByLabelText('Business name')).toBeNull();
    await waitFor(() => expect(sessionStorage.getItem(NEW_COMPANY_JOB_KEY)).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
  });

  it('a finished build stored for another company opens the form', async () => {
    writeNewCompanyJob(newCompanyOwner(API), {
      organizationId: 'org-new',
      jobId: null,
      ready: true,
      values: {
        name: 'Cedar Hollow Studio',
        industry: '',
        country: 'CA',
        baseCurrency: 'CAD',
        fiscalYearStart: 'january',
        timezone: 'America/Toronto',
      },
    });
    engine({});
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Add a company' })).toBeInTheDocument();
    expect(sessionStorage.getItem(NEW_COMPANY_JOB_KEY)).toBeNull();
  });

  it('drops a finished build entry that is too old to belong to this switch', () => {
    const values = {
      name: 'Cedar Hollow Studio',
      industry: '',
      country: 'CA',
      baseCurrency: 'CAD',
      fiscalYearStart: 'january',
      timezone: 'America/Toronto',
    } as const;
    const who = newCompanyOwner(API);
    const now = Date.now();
    writeNewCompanyJob(who, { organizationId: 'org-new', jobId: null, ready: true, readyAt: now, values });
    expect(readNewCompanyJob(who)).toMatchObject({ ready: true, readyAt: now });
    writeNewCompanyJob(who, {
      organizationId: 'org-new',
      jobId: null,
      ready: true,
      readyAt: now - READY_ENTRY_MAX_AGE_MS - 1,
      values,
    });
    expect(readNewCompanyJob(who)).toBeNull();
    expect(sessionStorage.getItem(NEW_COMPANY_JOB_KEY)).toBeNull();
    // No time recorded: treated as stale too.
    writeNewCompanyJob(who, { organizationId: 'org-new', jobId: null, ready: true, values });
    expect(readNewCompanyJob(who)).toBeNull();
    // A build that is not finished keeps its entry whatever its age.
    writeNewCompanyJob(who, { organizationId: 'org-new', jobId: '77', values });
    expect(readNewCompanyJob(who)).toMatchObject({ jobId: '77' });
  });

  it('invite step: checks the email, preselects Staff, keeps a failed row and retries once', async () => {
    const user = userEvent.setup();
    const { seen, calls } = engine({
      invites: [{ status: 500, body: { message: 'Internal server error' } }, { body: {} }],
    });
    const { router } = renderPage();
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    await screen.findByRole('heading', { name: 'Invite people to Cedar Hollow Studio' });
    await waitFor(() => expect(screen.getByLabelText('Role')).toHaveValue('2'));
    expect(screen.getByRole('option', { name: 'Staff', selected: true })).toBeInTheDocument();

    await user.type(screen.getByLabelText('Email'), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Send invite' }));
    expect(await screen.findByText('Enter an email address.')).toBeInTheDocument();
    expect(seen.filter((c) => c.path === '/api/invite')).toHaveLength(0);

    await user.clear(screen.getByLabelText('Email'));
    await user.type(screen.getByLabelText('Email'), 'sam.reed@example.test');
    await user.click(screen.getByRole('button', { name: 'Send invite' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('sam.reed@example.test');
    expect(screen.getByLabelText('Role')).toHaveValue('2');

    await user.click(screen.getByRole('button', { name: 'Send invite' }));
    const sent = await screen.findByRole('list', { name: 'Invitations sent' });
    expect(sent).toHaveTextContent('sam.reed@example.test');
    const invites = seen.filter((c) => c.method === 'PATCH' && c.path === '/api/invite');
    expect(invites).toHaveLength(2);
    expect(invites.every((c) => c.org === 'org-new')).toBe(true);
    const bodies = calls.filter((c) => c.path === '/api/invite').map((c) => c.body);
    expect(bodies).toEqual([
      { email: 'sam.reed@example.test', roleId: 2 },
      { email: 'sam.reed@example.test', roleId: 2 },
    ]);

    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
  });

  it('resumes a build after a reload', async () => {
    writeNewCompanyJob(newCompanyOwner(API), {
      organizationId: 'org-new',
      jobId: '77',
      values: {
        name: 'Cedar Hollow Studio',
        industry: '',
        country: 'CA',
        baseCurrency: 'CAD',
        fiscalYearStart: 'january',
        timezone: 'America/Toronto',
      },
    });
    const { seen } = engine({});
    renderPage();
    expect(
      await screen.findByRole('heading', { name: 'Invite people to Cedar Hollow Studio' }),
    ).toBeInTheDocument();
    expect(seen.some((c) => c.path === '/api/workspaces/build/77')).toBe(true);
    expect(seen.some((c) => c.method === 'POST' && c.path === '/api/workspaces')).toBe(false);
  });

  it('a failed build is retried on the same company, without creating another', async () => {
    const user = userEvent.setup();
    const { seen } = engine({
      jobs: [{ body: job('failed') }, { body: job('completed') }],
    });
    renderPage();
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(
      await screen.findByRole('heading', { name: 'We couldn’t finish setting up Cedar Hollow Studio' }),
    ).toBeInTheDocument();
    expect(readNewCompanyJob(newCompanyOwner(API))?.failed).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { name: 'Invite people to Cedar Hollow Studio' }),
    ).toBeInTheDocument();
    const rebuild = seen.filter((c) => c.method === 'POST' && c.path === '/api/organization/build');
    expect(rebuild).toHaveLength(1);
    expect(rebuild[0]!.org).toBe('org-new');
    expect(seen.filter((c) => c.method === 'POST' && c.path === '/api/workspaces')).toHaveLength(1);
  });

  it('is not available with sample data', async () => {
    setSession(DEMO_SESSION);
    const { seen } = engine({});
    renderPage();
    expect(await screen.findByText('Not available with sample data.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Business name')).toBeNull();
    expect(seen).toEqual([]);
  });
});
