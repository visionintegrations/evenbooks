import {
  CanActivate,
  Global,
  Module,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import knexFactory from 'knex';
import { knexSnakeCaseMappers, Model } from 'objection';
import request = require('supertest');
import Mysql2Client = require('knex/lib/dialects/mysql2');
import { AuthModule } from '@/modules/Auth/Auth.module';
import { MfaMethodRegistry } from '@/modules/Auth/two-factor/methods/MfaMethodRegistry.service';
import { UserTwoFactor } from '@/modules/Auth/two-factor/models/UserTwoFactor.model';
import { UserWebAuthnCredential } from '@/modules/Auth/two-factor/models/UserWebAuthnCredential.model';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantMetadata } from '@/modules/System/models/TenantMetadataModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { PlanSubscription } from '@/modules/Subscription/models/PlanSubscription';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { ObSystemAdminModule } from './SystemAdmin.module';

/**
 * The module over HTTP with the real models and query builder. Only the
 * database driver, the sign-in module and the global guards are replaced.
 */
type Stmt = { sql: string; bindings: any[] };

const HOST = 'admin.example.com';
const IP = '203.0.113.7';
const SETTINGS = {
  SYSTEM_ADMIN_EMAILS: '12:admin@example.com',
  SYSTEM_ADMIN_HOST: HOST,
  SYSTEM_ADMIN_ALLOWED_IPS: `${IP}/32`,
  EVENBOOKS_VERSION: '1.2.3',
};
const USER = {
  id: 12,
  email: 'Admin@example.com',
  password: 'user-password-hash',
  active: 1,
  verified: 1,
  tokens_valid_after: null,
};

let settings: Record<string, any>;
let user: Record<string, any> | null;
let twoFactor: jest.Mock;
/** When the authenticator app and the security keys were set up. */
let appSince: Date | string | null;
let keysSince: (Date | null)[];
let log: Stmt[];
let failOn: RegExp | null;
/** The stored company creation setting; null when it was never set. */
let stored: string | null;
/** The suspended companies, and the companies the admin belongs to. */
let suspended: Record<string, any>[];
let memberOf: number[];
let app: NestExpressApplication;
let prefixed: NestExpressApplication;
let jwt: JwtService;
const migrateList = jest.fn();
const emit = jest.fn();

function answer({ sql, bindings }: Stmt): any {
  if (failOn?.test(sql)) throw new Error('database gone');
  if (/^(begin|commit|rollback)/i.test(sql)) return {};
  if (/from `ob_system_settings`/i.test(sql)) {
    return stored === null ? [] : [{ value: stored }];
  }
  if (/^insert into `ob_tenant_suspensions`/i.test(sql)) {
    const columns = /\((.*?)\)/.exec(sql)![1].replace(/`/g, '').split(', ');
    suspended.push(
      Object.fromEntries(
        columns.map((name, i) => [name.toLowerCase(), bindings[i]]),
      ),
    );
  }
  if (/^delete from `ob_tenant_suspensions`/i.test(sql)) {
    suspended = suspended.filter((row) => !bindings.includes(row.tenant_id));
    return { affectedRows: 1 };
  }
  if (/from `ob_tenant_suspensions`/i.test(sql)) {
    return /where/i.test(sql)
      ? suspended.filter((row) => bindings.includes(row.tenant_id))
      : suspended;
  }
  // No company here is being deleted.
  if (/^update `tenants` set/i.test(sql)) return { affectedRows: 0 };
  if (/^update `ob_held_webhooks`/i.test(sql)) return { affectedRows: 0 };
  if (/from `ob_held_webhooks`.*group by/i.test(sql)) {
    return [
      { tenant_id: 1, status: 'waiting', total: 3 },
      { tenant_id: 1, status: 'failed', total: 1 },
    ];
  }
  if (/^select `id` from `ob_held_webhooks`/i.test(sql)) {
    return [{ id: 7 }, { id: 9 }];
  }
  if (/from `tenants` where/i.test(sql)) {
    return [1, 2]
      .filter((id) => bindings.includes(id) || bindings.includes(`org-${id}`))
      .map((id) => ({ id }));
  }
  if (/from `tenants_metadata` where/i.test(sql)) {
    return bindings.includes(1) ? [{ name: 'One' }] : [];
  }
  if (/from `user_tenants` where/i.test(sql)) {
    return memberOf.some((id) => bindings.includes(id)) ? [{ id: 1 }] : [];
  }
  if (/^insert/i.test(sql)) return { insertId: 1, affectedRows: 1 };
  if (
    /group by/i.test(sql) &&
    /from `(users|subscription_plan_subscriptions)`/i.test(sql)
  ) {
    return [];
  }
  if (/from `users`/i.test(sql)) return user ? [user] : [];
  if (/from `users_two_factor`/i.test(sql)) {
    return [{ user_id: 12, secret: 'x', enabled_at: appSince }];
  }
  if (/from `users_webauthn_credentials`/i.test(sql)) {
    return keysSince.map((created_at, id) => ({ id, created_at }));
  }
  if (/count\(.*ob_system_audit/i.test(sql)) return [{ count: 0 }];
  if (/from `tenants`/i.test(sql)) {
    const row = {
      created_at: new Date('2026-01-01T00:00:00Z'),
      initialized_at: 'x',
      seeded_at: 'x',
      build_job_id: null,
      is_deleting: 0,
      is_inactive: 0,
    };
    return [
      // Columns the query did not ask for must not reach the answer.
      { ...row, id: 1, organization_id: 'org-secret', stripe_customer_id: 's' },
      { ...row, id: 2, is_inactive: 1 },
      { ...row, id: 3, is_deleting: 1, is_inactive: 1 },
      { ...row, id: 4, initialized_at: null, build_job_id: '9' },
      { ...row, id: 5, seeded_at: null },
    ];
  }
  if (/from `tenants_metadata`/i.test(sql)) {
    return [{ tenant_id: 1, name: 'One' }];
  }
  if (/from `user_tenants`/i.test(sql)) return [{ tenant_id: 1, total: '3' }];
  if (/from `ob_auth_events`/i.test(sql)) {
    return [{ tenant_id: 1, last_at: new Date('2026-02-01T00:00:00Z') }];
  }
  throw new Error(`Unexpected query: ${sql}`);
}

/** A class, because a transaction makes its own client from it. */
class RecordingClient extends Mysql2Client {
  async acquireConnection() {
    return {};
  }
  async releaseConnection() {}
  async _query(_connection: any, obj: any) {
    const stmt = { sql: obj.sql as string, bindings: obj.bindings as any[] };
    log.push(stmt);
    obj.response = [answer(stmt), []];
    return obj;
  }
}

const recordingKnex = () =>
  knexFactory({
    client: RecordingClient as any,
    ...knexSnakeCaseMappers({ upperCase: true }),
  });

const systemModels = [
  SystemUser,
  TenantModel,
  TenantMetadata,
  UserTenant,
  PlanSubscription,
];

const twoFactorModels = [UserTwoFactor, UserWebAuthnCredential];

@Global()
@Module({
  providers: [
    {
      provide: ConfigService,
      useValue: { get: (key: string) => settings?.[key] },
    },
    {
      provide: SystemKnexConnection,
      useValue: {
        migrate: { list: migrateList },
        transaction: (run: any) => Model.knex().transaction(run),
      },
    },
    { provide: EventEmitter2, useValue: { emit } },
    ...systemModels.map((model) => ({ provide: model.name, useValue: model })),
  ],
  exports: [
    ConfigService,
    SystemKnexConnection,
    EventEmitter2,
    ...systemModels.map((model) => model.name),
  ],
})
class FakeSystemModule {}

@Module({
  imports: [JwtModule.register({ secret: 'test-secret' })],
  providers: [
    {
      provide: MfaMethodRegistry,
      useValue: { hasAnyEnrolled: (id: number) => twoFactor(id) },
    },
    ...twoFactorModels.map((model) => ({
      provide: model.name,
      useValue: model,
    })),
  ],
  exports: [
    JwtModule,
    MfaMethodRegistry,
    ...twoFactorModels.map((model) => model.name),
  ],
})
class FakeAuthModule {}

/** Like the app's global guards: says 401 to a request without a session. */
class SessionGuard implements CanActivate {
  canActivate(context: any): boolean {
    const { headers } = context.switchToHttp().getRequest();
    if (!/^Bearer ey/.test(headers.authorization ?? '')) {
      throw new UnauthorizedException();
    }
    return true;
  }
}

async function createApp(prefix?: string) {
  const fixture = await Test.createTestingModule({
    imports: [FakeSystemModule, ObSystemAdminModule],
    providers: [{ provide: APP_GUARD, useClass: SessionGuard }],
  })
    .overrideModule(AuthModule)
    .useModule(FakeAuthModule)
    .compile();
  const created = fixture.createNestApplication<NestExpressApplication>({
    logger: false,
  });
  if (prefix) created.setGlobalPrefix(prefix);
  created.set('trust proxy', 1);
  await created.init();
  return created;
}

beforeAll(async () => {
  Model.knex(recordingKnex());
  app = await createApp();
  prefixed = await createApp('/api');
  jwt = new JwtService({ secret: 'test-secret' });
});

afterAll(async () => {
  await app?.close();
  await prefixed?.close();
});

beforeEach(() => {
  settings = { ...SETTINGS };
  user = { ...USER };
  twoFactor = jest.fn().mockResolvedValue(true);
  appSince = new Date('2026-01-01T00:00:00Z');
  keysSince = [];
  log = [];
  failOn = null;
  stored = null;
  suspended = [];
  memberOf = [2];
  emit.mockReset();
  migrateList
    .mockReset()
    .mockResolvedValue([[{ name: 'a' }, { name: 'b' }], []]);
});

type Call = {
  method?: 'get' | 'head' | 'post' | 'put' | 'delete' | 'options';
  headers?: Record<string, string | undefined>;
  target?: NestExpressApplication;
};
const session = (claims: object = {}, options: object = { expiresIn: '1d' }) =>
  `Bearer ${jwt.sign({ sub: 12, iat_ms: Date.now(), ...claims }, options)}`;

const call = (path: string, { method = 'get', headers, target }: Call = {}) => {
  const req = request((target ?? app).getHttpServer())[method](path);
  const all: Record<string, string | undefined> = {
    Host: HOST,
    'X-Forwarded-For': IP,
    Authorization: session(),
    ...headers,
  };
  for (const [name, value] of Object.entries(all)) {
    if (value !== undefined) req.set(name, value);
  }
  return req;
};

/** The whole answer, with the requested path taken out. */
const answerOf = (res: request.Response, path: string) => {
  const headers = { ...res.headers };
  for (const name of ['date', 'etag', 'content-length']) delete headers[name];
  return {
    status: res.status,
    headers,
    body: res.text?.split(path).join('<path>'),
  };
};

/** The same path under a name that has no routes at all. */
const unknownTwin = (path: string) =>
  path.replace('ob/system', 'ob/nothing').replace('OB/SYSTEM', 'OB/NOTHING');

async function expectUnknown(path: string, options: Call = {}) {
  const twinPath = unknownTwin(path);
  expect(twinPath).not.toBe(path);

  const real = await call(path, options);
  const twin = await call(twinPath, options);
  expect(twin.status).toBe(404);
  expect(answerOf(real, path)).toEqual(answerOf(twin, twinPath));
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
const inserts = () => log.filter((s) => /^insert/i.test(s.sql));
const PATHS = [
  '/ob/system/companies',
  '/ob/system/status',
  '/ob/system/company-creation',
];

/** Each refusal alone: everything else about the request is right. */
const REFUSALS: [string, string | null, () => Call | void][] = [
  ['another host', 'host', () => ({ headers: { Host: 'books.example.com' } })],
  [
    'another address',
    'ip',
    () => ({ headers: { 'X-Forwarded-For': '203.0.113.8' } }),
  ],
  ['no session', null, () => ({ headers: { Authorization: undefined } })],
  [
    'a broken token',
    null,
    () => ({ headers: { Authorization: 'Bearer eyJ.x.y' } }),
  ],
  [
    'a token signed with another key',
    null,
    () => ({
      headers: {
        Authorization: `Bearer ${jwt.sign(
          { sub: 12 },
          { secret: 'other', expiresIn: '1d' },
        )}`,
      },
    }),
  ],
  [
    'an ended session',
    null,
    () => ({ headers: { Authorization: session({}, { expiresIn: -10 }) } }),
  ],
  [
    'a token without an end time',
    null,
    () => ({ headers: { Authorization: session({}, {}) } }),
  ],
  [
    'a signed-out session',
    null,
    () => {
      user!.tokens_valid_after = new Date(Date.now() + 60_000);
    },
  ],
  ['an API key', null, () => ({ headers: { Authorization: 'Bearer bc_key' } })],
  [
    'a removed user',
    null,
    () => {
      user = null;
    },
  ],
  [
    'a user who is not listed',
    'not_listed',
    () => {
      settings.SYSTEM_ADMIN_EMAILS = '13:admin@example.com';
    },
  ],
  [
    'another email listed for the id',
    'email_mismatch',
    () => {
      settings.SYSTEM_ADMIN_EMAILS = '12:other@example.com';
    },
  ],
  [
    'an email changed later',
    'email_mismatch',
    () => {
      // Another user than above: refusals are recorded once per user and reason.
      Object.assign(user!, { id: 14, email: 'new@example.com' });
      settings.SYSTEM_ADMIN_EMAILS = '14:admin@example.com';
      return { headers: { Authorization: session({ sub: 14 }) } };
    },
  ],
  [
    'an unverified email',
    'unverified',
    () => {
      user!.verified = 0;
    },
  ],
  [
    'an inactive user',
    'inactive',
    () => {
      user!.active = 0;
    },
  ],
  [
    'no two-factor',
    'no_two_factor',
    () => {
      twoFactor.mockResolvedValue(false);
    },
  ],
  [
    'a session from before two-factor was set up',
    'old_session',
    () => {
      appSince = new Date(Date.now() + 5000);
    },
  ],
  [
    'a failing lookup of the two-factor set-up time',
    null,
    () => {
      failOn = /from `users_two_factor`/i;
    },
  ],
  ...Object.keys(SETTINGS)
    .filter((name) => name.startsWith('SYSTEM_ADMIN'))
    .flatMap((name): [string, null, () => void][] => [
      [
        `${name} unset`,
        null,
        () => {
          delete settings[name];
        },
      ],
      [
        `${name} empty`,
        null,
        () => {
          settings[name] = ' ';
        },
      ],
      [
        `${name} malformed`,
        null,
        () => {
          settings[name] += ',!';
        },
      ],
    ]),
  [
    'a failing user lookup',
    null,
    () => {
      failOn = /from `users`/i;
    },
  ],
  [
    'a failing two-factor lookup',
    null,
    () => {
      twoFactor.mockRejectedValue(new Error('gone'));
    },
  ],
  [
    'an audit that cannot be written',
    null,
    () => {
      failOn = /^insert into `ob_system_audit`/i;
    },
  ],
];

describe('a refused request gets the answer of an unknown route', () => {
  it.each(REFUSALS)('%s', async (_name, reason, arrange) => {
    const options: Call = arrange() || {};
    for (const path of PATHS) {
      await expectUnknown(path, options);
      await expectUnknown(`/api${path}`, { ...options, target: prefixed });
    }
    await flush();
    const recorded = inserts().flatMap((s) => s.bindings);
    if (reason) {
      expect(recorded).toEqual(
        expect.arrayContaining(['refused', reason, user!.id, 'access']),
      );
      expect(recorded).not.toContain('allowed');
    } else if (!failOn) {
      expect(recorded).toEqual([]);
    }
    // Nothing was read for the answer.
    expect(log.some((s) => /from `tenants`/i.test(s.sql))).toBe(false);
    expect(migrateList).not.toHaveBeenCalled();
  });

  const SHAPES: [string, string, Call['method']][] = [
    ['HEAD', '/ob/system/companies', 'head'],
    ['a trailing slash', '/ob/system/companies/', 'get'],
    ['upper case', '/OB/SYSTEM/COMPANIES', 'get'],
    ['a query', '/ob/system/status?a=1', 'get'],
    ['the root', '/ob/system', 'get'],
    ['the root with a slash', '/ob/system/', 'get'],
    ['an unknown child', '/ob/system/companies/1', 'get'],
    ['an escaped letter', '/ob/system/%63ompanies', 'get'],
    ['a double slash', '/ob/system//companies', 'get'],
    ['POST', '/ob/system/companies', 'post'],
    ['PUT', '/ob/system/status', 'put'],
    ['the switch', '/ob/system/company-creation', 'put'],
    ['POST to the switch', '/ob/system/company-creation', 'post'],
    ['suspend', '/ob/system/companies/1/suspend', 'put'],
    ['reactivate', '/ob/system/companies/1/reactivate', 'put'],
    ['GET to suspend', '/ob/system/companies/1/suspend', 'get'],
    ['DELETE', '/ob/system/companies', 'delete'],
    ['OPTIONS', '/ob/system/companies', 'options'],
  ];
  it.each(SHAPES)('whatever the request: %s', async (_name, path, method) => {
    const prefix = /[A-Z]/.test(path) ? '/API' : '/api';
    for (const headers of [
      { Authorization: undefined },
      { Host: 'books.example.com' },
      { 'X-Forwarded-For': '198.51.100.1' },
    ]) {
      await expectUnknown(path, { method, headers });
      await expectUnknown(`${prefix}${path}`, {
        method,
        headers,
        target: prefixed,
      });
    }
  });
});

describe('the session must be newer than two-factor sign-in', () => {
  const SINCE = new Date('2026-12-01T10:00:00Z');
  const at = (offset: number) => SINCE.getTime() / 1000 + offset;
  const status = async (claims: object) => {
    const Authorization = session(claims, { expiresIn: '3650d' });
    return (await call('/ob/system/status', { headers: { Authorization } }))
      .status;
  };

  it('compares whole seconds and refuses the second of the set-up', async () => {
    appSince = SINCE;
    expect(await status({ iat: at(-1) })).toBe(404);
    expect(await status({ iat: at(0) })).toBe(404);
    // Signing in again is enough.
    expect(await status({ iat: at(1) })).toBe(200);
  });

  it('counts from the first method still in use', async () => {
    appSince = null;
    keysSince = [new Date(SINCE.getTime() + 60_000), SINCE];
    expect(await status({ iat: at(0) })).toBe(404);
    expect(await status({ iat: at(1) })).toBe(200);

    appSince = new Date(SINCE.getTime() - 60_000);
    expect(await status({ iat: at(-1) })).toBe(200);
  });

  it('refuses when either time is missing', async () => {
    const noIssueTime = `Bearer ${jwt.sign(
      { sub: 12, exp: Math.floor(Date.now() / 1000) + 60 },
      { noTimestamp: true },
    )}`;
    await expectUnknown('/ob/system/status', {
      headers: { Authorization: noIssueTime },
    });
    keysSince = [null];
    for (const missing of [null, 'not a date']) {
      appSince = missing;
      await expectUnknown('/ob/system/status');
    }
  });
});

describe('an allowed request', () => {
  it('lists the companies with the listed fields only', async () => {
    const res = await call('/ob/system/companies').expect(200);
    const base = {
      name: null,
      memberCount: 0,
      lastSignInAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      suspension: null,
      heldEvents: { waiting: 0, failed: 0 },
    };
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      companies: [
        {
          id: 1,
          name: 'One',
          createdAt: base.createdAt,
          memberCount: 3,
          lastSignInAt: '2026-02-01T00:00:00.000Z',
          state: 'active',
          suspension: null,
          heldEvents: { waiting: 3, failed: 1 },
        },
        { ...base, id: 2, state: 'inactive' },
        { ...base, id: 3, state: 'deleting' },
        { ...base, id: 4, state: 'building' },
        { ...base, id: 5, state: 'not_set_up' },
      ],
    });
  });

  it('shows the status with the listed fields only', async () => {
    const res = await call('/ob/system/status').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      version: '1.2.3',
      migrations: { state: 'up_to_date', appliedCount: 2, pendingCount: 0 },
      lastBackup: { result: 'unknown', finishedAt: null, sizeBytes: null },
    });
  });

  it('says unknown for what it cannot tell', async () => {
    migrateList.mockRejectedValue(new Error('gone'));
    for (const version of [undefined, '', 'a b']) {
      settings.EVENBOOKS_VERSION = version;
      const res = await call('/ob/system/status').expect(200);
      expect(res.body.version).toBe('unknown');
      expect(res.body.migrations).toEqual({
        state: 'unknown',
        appliedCount: null,
        pendingCount: null,
      });
    }
  });

  it('reports pending migrations', async () => {
    migrateList.mockResolvedValue([[{ name: 'a' }], [{ file: 'b' }]]);
    const res = await call('/ob/system/status').expect(200);
    expect(res.body.migrations).toEqual({
      state: 'pending',
      appliedCount: 1,
      pendingCount: 1,
    });
  });

  it('is recorded once, before anything is read', async () => {
    await call('/ob/system/companies').expect(200);
    const tables = log.map((s) => /(?:from|into) `(\w+)`/i.exec(s.sql)?.[1]);
    expect(tables.slice(0, 4)).toEqual([
      'USERS',
      'USERS_TWO_FACTOR',
      'USERS_WEBAUTHN_CREDENTIALS',
      'OB_SYSTEM_AUDIT',
    ]);
    expect(inserts()).toHaveLength(1);
    expect(inserts()[0].bindings).toEqual(
      expect.arrayContaining([
        12,
        'Admin@example.com',
        IP,
        'allowed',
        'companies.list',
      ]),
    );
  });

  it('works with the prefix, HEAD, a trailing slash and letter case', async () => {
    await call('/api/ob/system/status', { target: prefixed }).expect(200);
    await call('/ob/system/status', { method: 'head' }).expect(200);
    await call('/ob/system/status/').expect(200);
    await call('/OB/System/Status').expect(200);
    await call('/ob/system/status', {
      headers: { Host: 'ADMIN.example.com' },
    }).expect(200);
  });

  it('gets the usual answer for a route that does not exist', async () => {
    await expectUnknown('/ob/system/nothing');
    await expectUnknown('/ob/system');
  });
});

describe('the company creation switch', () => {
  const PATH = '/ob/system/company-creation';
  const put = (body: any) => call(PATH, { method: 'put' }).send(body);
  const OPEN = {
    state: 'open',
    setting: 'open',
    forcedByEnv: false,
    hasExceptions: false,
  };
  const statements = () =>
    log
      .map(
        (s) => /^(begin|commit|rollback|insert into `\w+`)/i.exec(s.sql)?.[0],
      )
      .filter(Boolean)
      .map((sql) => sql!.toLowerCase());
  const SETTINGS_ROW = 'insert into `ob_system_settings`';
  const AUDIT_ROW = 'insert into `ob_system_audit`';

  it('is open when it was never set, and shows the environment', async () => {
    const res = await call(PATH).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual(OPEN);
    expect(inserts()[0].bindings).toContain('company_creation.view');

    settings.signupRestrictions = { disabled: true, allowedEmails: ['a@b.c'] };
    stored = 'open';
    expect((await call(PATH).expect(200)).body).toEqual({
      state: 'closed',
      setting: 'open',
      forcedByEnv: true,
      hasExceptions: true,
    });
  });

  it('writes the change and its audit row in one transaction', async () => {
    const res = await put({ state: 'closed', reason: ' Too busy ' }).expect(
      200,
    );

    expect(res.body).toEqual({ ...OPEN, state: 'closed', setting: 'closed' });
    expect(statements()).toEqual([
      expect.stringMatching(/^begin/),
      SETTINGS_ROW,
      AUDIT_ROW,
      expect.stringMatching(/^commit/),
    ]);
    expect(inserts()[1].bindings).toEqual(
      expect.arrayContaining([
        12,
        IP,
        'allowed',
        'company_creation.set',
        'closed',
        'Too busy',
      ]),
    );
  });

  it.each([
    ['no reason', { state: 'closed' }, 'REASON_REQUIRED'],
    ['a blank reason', { state: 'closed', reason: '  ' }, 'REASON_REQUIRED'],
    [
      'a reason of another type',
      { state: 'closed', reason: {} },
      'REASON_REQUIRED',
    ],
    [
      'a long reason',
      { state: 'closed', reason: 'x'.repeat(256) },
      'REASON_TOO_LONG',
    ],
    ['no state', { reason: 'Why' }, 'STATE_INVALID'],
    ['another state', { state: 'ajar', reason: 'Why' }, 'STATE_INVALID'],
    ['a list', [], 'REASON_REQUIRED'],
  ])('refuses and records %s', async (_name, body, code) => {
    const res = await put(body).expect(400);

    expect(res.body.errors[0].type).toBe(code);
    expect(statements()).not.toContain(SETTINGS_ROW);
    expect(inserts()).toHaveLength(1);
    expect(inserts()[0].bindings).toEqual(
      expect.arrayContaining(['refused', 'company_creation.set', code]),
    );
  });

  it('cannot open what the environment keeps closed, but can close it', async () => {
    settings.signupRestrictions = { disabled: true };
    const res = await put({ state: 'open', reason: 'Why' }).expect(409);
    expect(res.body.errors[0].type).toBe('FORCED_BY_ENV');
    expect(inserts()[0].bindings).toContain('FORCED_BY_ENV');

    await put({ state: 'closed', reason: 'Why' }).expect(200);
  });

  it('changes nothing when the audit row cannot be written', async () => {
    failOn = /^insert into `ob_system_audit`/i;
    await put({ state: 'closed', reason: 'Why' }).expect(500);

    expect(statements().some((sql) => sql.startsWith('rollback'))).toBe(true);
    expect(statements().some((sql) => sql.startsWith('commit'))).toBe(false);
  });

  it('records a change that fails', async () => {
    failOn = /^insert into `ob_system_settings`/i;
    await put({ state: 'closed', reason: 'Why' }).expect(500);

    expect(inserts().pop()!.bindings).toEqual(
      expect.arrayContaining(['refused', 'company_creation.set', 'failed']),
    );
  });

  it('stores a reason the column can hold', async () => {
    await put({ state: 'closed', reason: 'Busy \u{1F600}' }).expect(200);
    expect(inserts()[1].bindings).toContain('Busy \uFFFD');
  });
});

describe('suspending a company', () => {
  const BODY = { reason: 'Unpaid', confirm: 'One' };
  const put = (
    action: 'suspend' | 'reactivate',
    body: any = BODY,
    { id = '1', org = 'org-2' }: { id?: string; org?: string } = {},
  ) =>
    call(`/ob/system/companies/${id}/${action}`, {
      method: 'put',
      headers: { 'organization-id': org || undefined },
    }).send(body);
  const audited = () => inserts().pop()!;

  beforeEach(() => {
    settings.SYSTEM_ADMIN_SUSPEND_ENABLED = 'true';
  });

  it('suspends and reactivates, each with its audit row', async () => {
    const res = await put('suspend').expect(200);
    const suspension = { suspendedAt: expect.any(String), reason: 'Unpaid' };
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ id: 1, suspension });
    expect(suspended).toMatchObject([
      { tenant_id: 1, suspended_by: 12, reason: 'Unpaid' },
    ]);
    const lock = log.findIndex((s) =>
      /from `tenants`.*for update/i.test(s.sql),
    );
    const write = log.findIndex((s) => /^insert/i.test(s.sql));
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(write);
    expect(log.filter((s) => /^(begin|commit)/i.test(s.sql))).toHaveLength(2);
    expect(audited().bindings).toEqual(
      expect.arrayContaining([
        12,
        IP,
        'allowed',
        'companies.suspend',
        '1',
        'Unpaid',
      ]),
    );

    // Beside the state, not instead of it.
    const list = await call('/ob/system/companies').expect(200);
    expect(list.body.companies[0]).toMatchObject({
      state: 'active',
      suspension,
    });
    expect(list.body.companies[1].suspension).toBeNull();

    const back = await put('reactivate').expect(200);
    expect(back.body).toEqual({ id: 1, suspension: null });
    expect(suspended).toEqual([]);
    expect(audited().bindings).toContain('companies.reactivate');
    // Failed events of the company are due again, in the same transaction.
    const due = log.findIndex((s) => /^update `ob_held_webhooks`/i.test(s.sql));
    const commits = log.flatMap((s, i) => (/^commit/i.test(s.sql) ? [i] : []));
    expect(log[due].bindings).toEqual([null, 7, 9]);
    expect(due).toBeGreaterThan(commits.at(-2)!);
    expect(due).toBeLessThan(commits.at(-1)!);
    // Only suspending drops the live dashboards; only reactivating replays.
    expect(emit.mock.calls).toEqual([
      ['ob.tenant.suspended', { tenantId: 1 }],
      ['ob.held-webhooks.ready', { tenantId: 1 }],
    ]);
  });

  it('is safe to repeat and keeps the first reason', async () => {
    await put('suspend').expect(200);
    const again = await put('suspend', { ...BODY, reason: 'Later' });
    expect([again.status, again.body.suspension.reason]).toEqual([
      200,
      'Unpaid',
    ]);
    expect(suspended).toHaveLength(1);
    expect(audited().bindings).toContain('Later');

    await put('reactivate').expect(200);
    await put('reactivate').expect(200);
  });

  it.each([
    ['no reason', { confirm: 'One' }, {}, 400, 'REASON_REQUIRED'],
    ['no name', { reason: 'Why' }, {}, 400, 'CONFIRMATION_MISMATCH'],
    [
      'a name in another case',
      { ...BODY, confirm: 'one' },
      {},
      400,
      'CONFIRMATION_MISMATCH',
    ],
    ['no header', BODY, { org: '' }, 400, 'ORGANIZATION_REQUIRED'],
    ['an unknown header', BODY, { org: 'org-9' }, 400, 'ORGANIZATION_REQUIRED'],
    [
      'the header of a company of others',
      BODY,
      { org: 'org-1' },
      400,
      'ORGANIZATION_REQUIRED',
    ],
    ['an unknown company', BODY, { id: '99' }, 404, 'COMPANY_NOT_FOUND'],
    ['an id that is no number', BODY, { id: '1x' }, 404, 'COMPANY_NOT_FOUND'],
  ])(
    'refuses and records %s, both ways',
    async (_name, body, options, status, code) => {
      for (const action of ['suspend', 'reactivate'] as const) {
        const res = await put(action, body, options);
        expect([res.status, res.body.errors[0].type]).toEqual([status, code]);
        expect(audited().bindings).toEqual(
          expect.arrayContaining(['refused', `companies.${action}`, code]),
        );
      }
      expect(suspended).toEqual([]);
    },
  );

  it('cannot suspend the own company', async () => {
    const own = { reason: 'Why', confirm: '2' };
    const res = await put('suspend', own, { id: '2' }).expect(409);
    expect(res.body.errors[0].type).toBe('OWN_COMPANY');
    expect(suspended).toEqual([]);
  });

  it('takes the id as the name of a company without one', async () => {
    memberOf = [1];
    const body = { reason: 'Why', confirm: '2' };
    await put('suspend', body, { id: '2', org: 'org-1' }).expect(200);
    expect(suspended).toMatchObject([{ tenant_id: 2 }]);
  });

  it.each([undefined, '', 'false', '1', 'TRUE'])(
    'is off when the setting is %p, but reactivating still works',
    async (value) => {
      suspended = [{ tenant_id: 1, reason: 'Old', suspended_at: new Date() }];
      settings.SYSTEM_ADMIN_SUSPEND_ENABLED = value;
      const res = await put('suspend').expect(409);
      expect(res.body.errors[0].type).toBe('SUSPEND_DISABLED');
      expect(audited().bindings).toContain('SUSPEND_DISABLED');

      await put('reactivate').expect(200);
      expect(suspended).toEqual([]);
    },
  );

  it('is rolled back when the audit row cannot be written', async () => {
    failOn = /^insert into `ob_system_audit`/i;
    await put('suspend').expect(500);
    expect(log.some((s) => /^rollback/i.test(s.sql))).toBe(true);
    expect(log.some((s) => /^commit/i.test(s.sql))).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });
});
