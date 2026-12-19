import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockOnboarding as M } from '@/mocks/api';
import { setSession, signOut } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { SetupCompanyPage } from './SetupCompanyPage';
import { readSetupJob, SETUP_JOB_KEY, SETUP_TIMING, setupJobOwner, writeSetupJob } from './setup-logic';

// These pages chain several requests (and a router navigation); give slow CI machines room.
configure({ asyncUtilTimeout: 5000 });

const API = {
  mode: 'api' as const,
  token: 'tok',
  organizationId: 'org-new',
  email: 'robin.ash@example.test',
};
const path = (req: Request) => new URL(req.url).pathname;
const renderPage = () => renderRoute(() => <SetupCompanyPage />, { routePath: '/setup' });

/** Scripted engine: organization/current and the job answer from queues (the last answer repeats). */
function engine(opts: {
  orgs: unknown[];
  jobs?: { status?: number; body: unknown }[];
  build?: { status?: number; body: unknown };
}) {
  const take = <T,>(q: T[]) => (q.length > 1 ? q.shift()! : q[0]!);
  return stubEngine((req) => {
    const p = path(req);
    if (p === '/api/organization/current') return { body: take(opts.orgs) };
    if (p === '/api/organization/build') return opts.build ?? { body: M.buildStarted };
    if (p.startsWith('/api/organization/build/')) return take(opts.jobs ?? [{ body: M.job('completed') }]);
    return undefined;
  });
}

async function fillForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Business name'), 'Willow Creek Pottery');
  await user.selectOptions(screen.getByLabelText('Country'), 'CA');
  await user.selectOptions(screen.getByLabelText('First month of fiscal year'), 'april');
}

describe('<SetupCompanyPage />', () => {
  it('starts with the business name from the sign-up page', async () => {
    setSession(API);
    sessionStorage.setItem('evenbooks.pendingCompanyName', 'Willow Creek Pottery');
    engine({ orgs: [M.organizationNotReady] });
    renderPage();
    expect(await screen.findByLabelText('Business name')).toHaveValue('Willow Creek Pottery');
    expect(
      screen.getByText(/this creates your company, with you as its first admin user/),
    ).toBeInTheDocument();
    setSession(null);
  });

  const saved = { ...SETUP_TIMING };
  beforeAll(() => {
    SETUP_TIMING.pollMs = 0;
    SETUP_TIMING.readyMs = 0;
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

  it('builds the company, shows progress and lands on Home', async () => {
    const user = userEvent.setup();
    const calls = engine({
      orgs: [M.organizationNotReady, M.organizationReady],
      jobs: [{ body: M.job('waiting') }, { body: M.job('running', 50) }, { body: M.job('completed', 100) }],
    });
    const { router } = renderPage();
    await fillForm(user);
    // Country sets the home currency default.
    expect(screen.getByLabelText('Home currency')).toHaveValue('CAD');
    expect(screen.getByText('You can’t change this after you add transactions.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Set up company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    const build = calls.find((c) => c.method === 'POST' && c.path === '/api/organization/build');
    expect(build?.body).toMatchObject({
      name: 'Willow Creek Pottery',
      location: 'CA',
      baseCurrency: 'CAD',
      fiscalYear: 'april',
      language: 'en',
    });
    expect((build?.body as Record<string, unknown>).timezone).toBeTruthy();
    expect(sessionStorage.getItem(SETUP_JOB_KEY)).toBeNull();
  });

  it('shows the building steps and the ready message', async () => {
    const user = userEvent.setup();
    SETUP_TIMING.readyMs = 60_000;
    try {
      engine({ orgs: [M.organizationNotReady, M.organizationReady] });
      renderPage();
      await fillForm(user);
      await user.click(screen.getByRole('button', { name: 'Set up company' }));
      expect(await screen.findByRole('heading', { name: 'Your company is ready' })).toBeInTheDocument();
      expect(screen.getByText('Adding a starter chart of accounts')).toBeInTheDocument();
    } finally {
      SETUP_TIMING.readyMs = 0;
    }
  });

  it('a failed build offers Try again with the values kept', async () => {
    const user = userEvent.setup();
    engine({ orgs: [M.organizationNotReady], jobs: [{ body: M.job('failed') }] });
    renderPage();
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Set up company' }));
    expect(await screen.findByRole('heading', { name: 'Setup didn’t finish' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByLabelText('Business name')).toHaveValue('Willow Creek Pottery');
    expect(screen.getByLabelText('Country')).toHaveValue('CA');
    expect(screen.getByLabelText('First month of fiscal year')).toHaveValue('april');
  });

  it('tolerates 5xx while polling', async () => {
    const user = userEvent.setup();
    engine({
      orgs: [M.organizationNotReady, M.organizationReady],
      jobs: [{ status: 502, body: {} }, { status: 503, body: {} }, { body: M.job('completed') }],
    });
    const { router } = renderPage();
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Set up company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
  });

  it('falls back to organization/current when the job is not found', async () => {
    const user = userEvent.setup();
    const calls = engine({
      orgs: [M.organizationNotReady, M.organizationBuilding, M.organizationReady],
      jobs: [{ status: 404, body: M.error('JOB_NOT_FOUND') }],
    });
    const { router } = renderPage();
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Set up company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    expect(calls.filter((c) => c.path.startsWith('/api/organization/build/'))).toHaveLength(1);
  });

  it('TENANT_IS_BUILDING resumes polling', async () => {
    const user = userEvent.setup();
    engine({
      orgs: [M.organizationNotReady, M.organizationBuilding, M.organizationReady],
      build: { status: 400, body: M.error('TENANT_IS_BUILDING') },
    });
    const { router } = renderPage();
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Set up company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
  });

  it('TENANT_ALREADY_BUILT goes to Home', async () => {
    const user = userEvent.setup();
    engine({ orgs: [M.organizationNotReady], build: { status: 400, body: M.error('TENANT_ALREADY_BUILT') } });
    const { router } = renderPage();
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Set up company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
  });

  it('a reload during the build resumes the building state from the stored job', async () => {
    writeSetupJob(setupJobOwner(API), '41');
    SETUP_TIMING.readyMs = 60_000;
    try {
      const calls = engine({
        orgs: [M.organizationNotReady, M.organizationReady],
        jobs: [{ body: M.job('running') }, { body: M.job('completed') }],
      });
      renderPage();
      expect(await screen.findByRole('heading', { name: 'Your company is ready' })).toBeInTheDocument();
      expect(screen.queryByLabelText('Business name')).not.toBeInTheDocument();
      expect(calls.some((c) => c.path === '/api/organization/build/41')).toBe(true);
      expect(calls.some((c) => c.method === 'POST')).toBe(false);
    } finally {
      SETUP_TIMING.readyMs = 0;
    }
  });

  it('does not resume a job stored for another user or company', async () => {
    writeSetupJob(setupJobOwner({ ...API, email: 'someone.else@example.test' }), '41');
    const calls = engine({ orgs: [M.organizationNotReady] });
    renderPage();
    expect(await screen.findByLabelText('Business name')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/organization/build/41')).toBe(false);
    expect(sessionStorage.getItem(SETUP_JOB_KEY)).toBeNull();
  });

  it('ignores a job id stored in the old plain format', async () => {
    sessionStorage.setItem(SETUP_JOB_KEY, '41');
    const calls = engine({ orgs: [M.organizationNotReady] });
    renderPage();
    expect(await screen.findByLabelText('Business name')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/organization/build/41')).toBe(false);
  });

  it('sign-out clears the stored job', () => {
    writeSetupJob(setupJobOwner(API), '41');
    expect(readSetupJob(setupJobOwner(API))).toBe('41');
    signOut();
    expect(sessionStorage.getItem(SETUP_JOB_KEY)).toBeNull();
  });

  it('a reload with a build running but no stored id shows the building state', async () => {
    engine({ orgs: [M.organizationBuilding], jobs: [{ body: M.job('running') }] });
    renderPage();
    expect(await screen.findByRole('heading', { name: /^Setting up/ })).toBeInTheDocument();
  });

  it('needs a business name', async () => {
    const user = userEvent.setup();
    const calls = engine({ orgs: [M.organizationNotReady] });
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Set up company' }));
    expect(await screen.findByText('Enter your business name')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});
