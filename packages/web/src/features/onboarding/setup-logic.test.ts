import { describe, expect, it } from 'vitest';
import type { BuildJobStatus, OrganizationStatus } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import {
  acceptInviteSchema,
  browserCountry,
  CURRENCIES,
  defaultCurrency,
  forgotSchema,
  pollBuild,
  POLL_TIMEOUT_MS,
  resetSchema,
  setupSchema,
  signupSchema,
  stepFor,
  timezoneOptions,
  type BuildStep,
} from './setup-logic';

const firstError = (r: {
  success: boolean;
  error?: { issues: { path: (string | number)[]; message: string }[] };
}) => (r.success ? null : { path: r.error!.issues[0]!.path.join('.'), message: r.error!.issues[0]!.message });

describe('schemas', () => {
  const ok = {
    firstName: 'Robin',
    lastName: 'Ash',
    email: 'robin.ash@example.test',
    password: 'p'.repeat(10),
  };

  it('signup: password length 10-128 and a valid email', () => {
    expect(signupSchema.safeParse(ok).success).toBe(true);
    expect(firstError(signupSchema.safeParse({ ...ok, password: 'p'.repeat(9) }))).toEqual({
      path: 'password',
      message: 'Use at least 10 characters',
    });
    expect(firstError(signupSchema.safeParse({ ...ok, password: 'p'.repeat(129) }))?.path).toBe('password');
    expect(signupSchema.safeParse({ ...ok, password: 'p'.repeat(128) }).success).toBe(true);
    expect(firstError(signupSchema.safeParse({ ...ok, email: 'nope' }))).toEqual({
      path: 'email',
      message: 'Enter a valid email',
    });
    expect(firstError(signupSchema.safeParse({ ...ok, firstName: ' ' }))?.path).toBe('firstName');
  });

  it('forgot: email required', () => {
    expect(firstError(forgotSchema.safeParse({ email: '' }))?.message).toBe('Enter your email');
  });

  it('reset: confirm must match', () => {
    expect(resetSchema.safeParse({ password: 'p'.repeat(10), confirm: 'p'.repeat(10) }).success).toBe(true);
    expect(firstError(resetSchema.safeParse({ password: 'p'.repeat(10), confirm: 'q'.repeat(10) }))).toEqual({
      path: 'confirm',
      message: 'The passwords don’t match',
    });
  });

  it('accept invite: names and password', () => {
    expect(
      acceptInviteSchema.safeParse({ firstName: 'Sam', lastName: 'Reed', password: 'short' }).success,
    ).toBe(false);
  });

  it('setup: required fields', () => {
    const good = {
      name: 'Willow Creek Pottery',
      industry: '',
      country: 'US',
      baseCurrency: 'USD',
      fiscalYearStart: 'january',
      timezone: 'America/Chicago',
    };
    expect(setupSchema.safeParse(good).success).toBe(true);
    expect(firstError(setupSchema.safeParse({ ...good, name: '  ' }))).toEqual({
      path: 'name',
      message: 'Enter your business name',
    });
    expect(setupSchema.safeParse({ ...good, fiscalYearStart: 'January' }).success).toBe(false);
  });
});

describe('setup defaults', () => {
  it('defaults the home currency from the country', () => {
    expect(defaultCurrency('US')).toBe('USD');
    expect(defaultCurrency('GB')).toBe('GBP');
    expect(defaultCurrency('DE')).toBe('EUR');
    expect(defaultCurrency('ZZ')).toBe('USD');
    expect(CURRENCIES).toContain('CAD');
    expect(new Set(CURRENCIES).size).toBe(CURRENCIES.length);
  });

  it('suggests the country from the browser locale', () => {
    expect(browserCountry('en-GB')).toBe('GB');
    expect(browserCountry('en')).toBe('US');
    expect(browserCountry('xx-QQ')).toBe('US');
  });

  it('keeps an unknown current zone in the list', () => {
    expect(timezoneOptions('Mars/Base')[0]).toBe('Mars/Base');
    expect(timezoneOptions('UTC').filter((z) => z === 'UTC').length).toBeLessThanOrEqual(1);
  });
});

describe('pollBuild', () => {
  const org = (over: Partial<OrganizationStatus> = {}): OrganizationStatus => ({
    organizationId: 'org-new',
    name: '',
    isReady: false,
    isBuildRunning: true,
    buildJobId: '41',
    ...over,
  });
  const job = (state: BuildJobStatus['state']): BuildJobStatus => ({ id: '41', state, progress: 0 });

  /** Runs pollBuild with scripted answers (a value, an Error to throw) and a fake clock. */
  function run(jobId: string | null, jobs: (BuildJobStatus | Error)[], orgs: (OrganizationStatus | Error)[]) {
    let t = 0;
    const steps: BuildStep[] = [];
    const seen: string[] = [];
    const next = <T>(list: (T | Error)[], what: string): Promise<T> => {
      seen.push(what);
      const v = list.length > 1 ? list.shift()! : list[0]!;
      return v instanceof Error ? Promise.reject(v) : Promise.resolve(v);
    };
    const result = pollBuild(jobId, {
      jobStatus: () => next(jobs, 'job'),
      currentOrganization: () => next(orgs, 'org'),
      sleep: async (ms) => {
        t += ms;
      },
      now: () => t,
      onStep: (s) => steps.push(s),
    });
    return { result, steps, seen, elapsed: () => t };
  }

  it('waiting → running → completed, then confirms is_ready', async () => {
    const r = run('41', [job('waiting'), job('running'), job('completed')], [org({ isReady: true })]);
    expect(await r.result).toBe('ready');
    expect(r.steps).toEqual([1, 2]);
    expect(r.seen).toEqual(['job', 'job', 'job', 'org']);
  });

  it('keeps checking the organization until it says ready after the job completes', async () => {
    const r = run('41', [job('completed')], [org(), org({ isReady: true })]);
    expect(await r.result).toBe('ready');
    expect(r.seen).toEqual(['job', 'org', 'org']);
  });

  it('stops on a failed job', async () => {
    expect(await run('41', [job('running'), job('failed')], [org()]).result).toBe('failed');
  });

  it('tolerates 5xx and network errors', async () => {
    const r = run(
      '41',
      [new ApiError('down', 502), new TypeError('fetch failed'), job('completed')],
      [org({ isReady: true })],
    );
    expect(await r.result).toBe('ready');
  });

  it('falls back to organization/current when the job is gone (404)', async () => {
    const r = run('41', [new ApiError('gone', 404)], [org(), org({ isReady: true })]);
    expect(await r.result).toBe('ready');
    expect(r.seen).toEqual(['job', 'org', 'org']);
  });

  it('without a job id, reads the organization and picks up its job id', async () => {
    const r = run(null, [job('completed')], [org({ buildJobId: null }), org(), org({ isReady: true })]);
    expect(await r.result).toBe('ready');
    expect(r.seen).toEqual(['org', 'org', 'job', 'org']);
  });

  it('gives up after 5 minutes', async () => {
    const r = run('41', [job('running')], [org()]);
    expect(await r.result).toBe('timeout');
    expect(r.elapsed()).toBeGreaterThanOrEqual(POLL_TIMEOUT_MS);
  });

  it('rethrows other client errors', async () => {
    await expect(run('41', [new ApiError('nope', 403)], [org()]).result).rejects.toThrow('nope');
  });

  it('maps job states to steps', () => {
    expect(stepFor(null)).toBe(0);
    expect(stepFor(job('waiting'))).toBe(0);
    expect(stepFor(job('running'))).toBe(1);
    expect(stepFor(job('completed'))).toBe(2);
  });
});
