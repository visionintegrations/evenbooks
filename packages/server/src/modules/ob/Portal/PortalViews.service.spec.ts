import { AuthSocketAuthorizationService } from '@/modules/Auth/commands/AuthSocketAuthorization.service';
import {
  isScannerUserAgent,
  MAX_VIEW_IDS,
  PortalViewsService,
} from './PortalViews.service';

/** Evenbooks M7e: invoice "Viewed" tracking (V1-V3). */

const fakeKnex = () => {
  const calls: Record<string, any> = {};
  const builder: any = {
    insert: jest.fn((row) => ((calls.insert = row), builder)),
    onConflict: jest.fn((cols) => ((calls.onConflict = cols), builder)),
    merge: jest.fn((m) => ((calls.merge = m), Promise.resolve())),
  };
  const knex: any = jest.fn(
    (table: string) => ((calls.table = table), builder),
  );
  knex.raw = jest.fn((sql: string) => ({ sql }));
  return { knex, calls, builder };
};

const BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/** A real M8a authorizer over fake JWT / membership / user lookups. */
const realAuth = (opts: {
  tenantId?: number;
  verify?: () => Promise<any>;
  tokensValidAfter?: string | null;
  mfaRequiredWithoutMethod?: boolean;
}) => {
  const jwt = {
    verifyAsync: jest.fn(
      opts.verify ??
        (() =>
          Promise.resolve({
            sub: '5',
            exp: Math.floor(Date.now() / 1000) + 3600,
            iat: Math.floor(Date.now() / 1000) - 600,
            iat_ms: Date.now() - 600_000,
          })),
    ),
  };
  const membershipQuery: any = {};
  for (const m of ['joinRelated', 'withGraphJoined'])
    membershipQuery[m] = () => membershipQuery;
  membershipQuery.findOne = () =>
    Promise.resolve({
      tenantId: opts.tenantId ?? 1,
      tenant: { isActive: true },
    });
  const userTenantModel = { query: () => membershipQuery };
  const systemUserModel = {
    query: () => ({
      findById: () =>
        Promise.resolve({
          id: 5,
          tokensValidAfter: opts.tokensValidAfter ?? null,
        }),
    }),
  };
  const policy = {
    isRequiredForTenant: () => Promise.resolve(!!opts.mfaRequiredWithoutMethod),
  };
  const mfa = { hasAnyEnrolled: () => Promise.resolve(false) };
  return new AuthSocketAuthorizationService(
    jwt as any,
    userTenantModel as any,
    policy as any,
    mfa as any,
    systemUserModel as any,
    { findSuspendedIds: async () => new Set() } as any,
    { isInactive: async () => false } as any,
  );
};

const build = (auth: AuthSocketAuthorizationService) => {
  const { knex, calls } = fakeKnex();
  const s = new PortalViewsService((() => knex) as any, auth);
  return { s, calls, knex };
};

const session = (over: Record<string, unknown> = {}) => ({
  authorization: 'Bearer eyJ.a.b',
  organizationId: 'org-a',
  userAgent: BROWSER,
  ...over,
});

describe('PortalViewsService (M7e)', () => {
  it('upserts one row per invoice and source: first view kept, last view and count bumped', async () => {
    const { s, calls } = build(realAuth({}));
    await s.recordView(1, 42, 'invoice_link', { userAgent: BROWSER });
    expect(calls.table).toBe('obPortalViews');
    expect(calls.insert).toMatchObject({
      resourceType: 'SaleInvoice',
      resourceId: 42,
      source: 'invoice_link',
      viewCount: 1,
    });
    expect(calls.insert.firstViewedAt).toBe(calls.insert.lastViewedAt);
    expect(calls.onConflict).toEqual(['resourceType', 'resourceId', 'source']);
    expect(Object.keys(calls.merge).sort()).toEqual([
      'lastViewedAt',
      'viewCount',
    ]);
    expect(calls.merge.viewCount.sql).toContain('view_count` + 1');
  });

  it('ignores a valid, fully signed-in user of the same company', async () => {
    const { s, calls } = build(realAuth({ tenantId: 1 }));
    await s.recordView(1, 42, 'portal', session());
    expect(calls.insert).toBeUndefined();
  });

  it('counts a valid user of another company (a customer-side view)', async () => {
    const { s, calls } = build(realAuth({ tenantId: 2 }));
    await s.recordView(1, 42, 'portal', session());
    expect(calls.insert).toBeDefined();
  });

  it('counts a garbage token as anonymous (the beacon never fails on auth)', async () => {
    const { s, calls } = build(
      realAuth({ verify: () => Promise.reject(new Error('jwt malformed')) }),
    );
    await expect(
      s.recordView(
        1,
        42,
        'invoice_link',
        session({ authorization: 'Bearer junk' }),
      ),
    ).resolves.toBeUndefined();
    expect(calls.insert).toBeDefined();
  });

  it('counts a revoked session (M8a tokens_valid_after) as anonymous', async () => {
    const { s, calls } = build(
      realAuth({ tenantId: 1, tokensValidAfter: new Date().toISOString() }),
    );
    await s.recordView(1, 42, 'invoice_link', session());
    expect(calls.insert).toBeDefined();
  });

  it('counts a user whose company requires two-step sign-in they have not set up', async () => {
    const { s, calls } = build(
      realAuth({ tenantId: 1, mfaRequiredWithoutMethod: true }),
    );
    await s.recordView(1, 42, 'invoice_link', session());
    expect(calls.insert).toBeDefined();
  });

  it('counts a first-step-only sign-in (the challenge token is not a JWT)', async () => {
    const { s, calls } = build(
      realAuth({
        tenantId: 1,
        verify: () => Promise.reject(new Error('jwt malformed')),
      }),
    );
    await s.recordView(
      1,
      42,
      'invoice_link',
      session({ authorization: 'Bearer abc123challenge' }),
    );
    expect(calls.insert).toBeDefined();
  });

  it.each([
    'Mozilla/5.0 HeadlessChrome/120.0',
    'Googlebot/2.1',
    'SomeCrawler 1.0',
    'Spider',
    'Microsoft Office Preview',
  ])('skips a scanner user agent: %s', async (ua) => {
    expect(isScannerUserAgent(ua)).toBe(true);
    const { s, calls } = build(realAuth({}));
    await s.recordView(1, 42, 'invoice_link', { userAgent: ua });
    expect(calls.insert).toBeUndefined();
  });

  it('caps the views lookup at 200 ids and validates them', async () => {
    const { s } = build(realAuth({}));
    const ids = Array.from({ length: MAX_VIEW_IDS + 1 }, (_, i) => i + 1);
    await expect(s.invoiceViews(ids)).rejects.toMatchObject({
      errorType: 'TOO_MANY_IDS',
    });
    await expect(s.invoiceViews([1, -2])).rejects.toMatchObject({
      errorType: 'INVALID_IDS',
    });
    await expect(s.invoiceViews([])).resolves.toEqual([]);
  });
});
