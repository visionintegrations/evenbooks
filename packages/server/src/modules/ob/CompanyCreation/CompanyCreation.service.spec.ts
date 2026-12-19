import { Logger } from '@nestjs/common';
import knexFactory from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { AuthSignupService } from '@/modules/Auth/commands/AuthSignup.service';
import { GetAuthMetaService } from '@/modules/Auth/queries/GetAuthMeta.service';
import { CreateWorkspaceService } from '@/modules/EE/Workspaces/commands/CreateWorkspace.service';
import { CompanyCreationService } from './CompanyCreation.service';
import { ObSystemSetting } from './models/ObSystemSetting.model';

/** The real model and query builder; only the database driver is replaced. */
function build(value: string | null | Error, restrictions: object = {}) {
  const knex = knexFactory({
    client: 'mysql2',
    ...knexSnakeCaseMappers({ upperCase: true }),
  });
  const client: any = knex.client;
  client.acquireConnection = async () => ({});
  client.releaseConnection = async () => undefined;
  client._query = async (_connection: any, obj: any) => {
    if (value instanceof Error) throw value;
    obj.response = [value === null ? [] : [{ value }], []];
    return obj;
  };
  class Setting extends ObSystemSetting {}
  Setting.knex(knex);
  const config: any = {
    get: (key: string) =>
      key === 'signupRestrictions'
        ? {
            disabled: false,
            allowedEmails: [],
            allowedDomains: [],
            ...restrictions,
          }
        : key === 'signupConfirmation'
          ? { enabled: false }
          : undefined,
  };
  return {
    config,
    service: new CompanyCreationService(config, Setting as any),
  };
}

const EMAIL = 'robin@example.test';
const gone = () => new Error('database gone');

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('whether a company may be created', () => {
  const FORCED = { disabled: true };
  const LISTED = { allowedEmails: [EMAIL] };
  const DOMAIN = { allowedDomains: ['example.test'] };
  const OTHER = { allowedDomains: ['other.test'] };
  // setting, environment, sign-up answer, add-a-company answer
  const CASES: [string | null | Error, object, string | null, string | null][] =
    [
      [null, {}, null, null],
      ['open', {}, null, null],
      ['closed', {}, 'SIGNUP_RESTRICTED', 'COMPANY_CREATION_CLOSED'],
      ['closed', LISTED, null, null],
      ['closed', DOMAIN, null, null],
      [
        'closed',
        OTHER,
        'SIGNUP_RESTRICTED_NOT_ALLOWED',
        'COMPANY_CREATION_CLOSED',
      ],
      ['open', OTHER, null, null],
      ['open', FORCED, 'SIGNUP_RESTRICTED', 'COMPANY_CREATION_CLOSED'],
      [null, { ...FORCED, ...LISTED }, null, null],
      [
        gone(),
        {},
        'COMPANY_CREATION_UNAVAILABLE',
        'COMPANY_CREATION_UNAVAILABLE',
      ],
      [
        'nonsense',
        LISTED,
        'COMPANY_CREATION_UNAVAILABLE',
        'COMPANY_CREATION_UNAVAILABLE',
      ],
    ];

  it.each(CASES)('%s with %j', async (value, env, signup, company) => {
    const { service } = build(value, env);
    const typeOf = (run: Promise<void>) =>
      run.then(
        () => null,
        (error) => error.errorType,
      );
    expect(await typeOf(service.assertSignupAllowed(EMAIL))).toBe(signup);
    expect(await typeOf(service.assertCompanyAllowed(EMAIL))).toBe(company);
  });
});

describe('the state shown', () => {
  it.each([
    [null, {}, 'open', 'open', false],
    ['closed', {}, 'closed', 'closed', false],
    ['open', { disabled: true }, 'closed', 'open', true],
    [gone(), {}, 'closed', 'unknown', false],
    ['nonsense', {}, 'closed', 'unknown', false],
  ] as const)('%s with %j', async (value, env, state, setting, forcedByEnv) => {
    const { config, service } = build(value, env);

    expect(await service.getState()).toEqual({
      state,
      setting,
      forcedByEnv,
      hasExceptions: false,
    });
    const meta = await new GetAuthMetaService(config, service).getAuthMeta();
    expect(meta.signupDisabled).toBe(state === 'closed');
  });
});

describe('whether the sign-up page says some emails are let in', () => {
  const LISTS = {
    allowedEmails: [EMAIL],
    allowedDomains: ['example.test'],
  };
  it.each([
    ['closed', LISTS, true],
    ['closed', { allowedEmails: [EMAIL] }, true],
    ['closed', { allowedDomains: ['example.test'] }, true],
    ['open', { ...LISTS, disabled: true }, true],
    ['closed', {}, false],
    ['open', LISTS, false],
    [gone(), LISTS, false],
    ['nonsense', LISTS, false],
  ] as const)('%s with %j: %s', async (value, env, expected) => {
    const { config, service } = build(value as any, env);
    const meta = await new GetAuthMetaService(config, service).getAuthMeta();

    // The whole answer: never the emails or domains themselves.
    expect(meta).toEqual({
      signupDisabled: value !== 'open' || 'disabled' in env,
      signupHasExceptions: expected,
      googleEnabled: false,
    });
  });
});

describe('each way to create a company asks first', () => {
  const REFUSED = ['closed', gone()];

  it.each(REFUSED)('sign-up and Google sign-up: %s', async (value) => {
    const { config, service } = build(value);
    const tenants = { createTenant: jest.fn() };
    const users = { query: jest.fn() };
    const signup = new AuthSignupService(
      config,
      { emitAsync: jest.fn() } as any,
      tenants as any,
      {} as any,
      users as any,
      service,
    );
    const person = { firstName: 'R', lastName: 'A', email: EMAIL };
    await expect(
      signup.signUp({ ...person, password: 'long-enough-pw-1' } as any),
    ).rejects.toHaveProperty('errorType');
    await expect(
      signup.signUpWithGoogle({ ...person, googleId: 'g' }),
    ).rejects.toHaveProperty('errorType');
    expect(users.query).not.toHaveBeenCalled();
    expect(tenants.createTenant).not.toHaveBeenCalled();
  });

  it.each(REFUSED)('adding a company: %s', async (value) => {
    const { service } = build(value);
    const knex = { transaction: jest.fn() };
    const queue = { add: jest.fn() };
    const users = {
      query: () => ({
        findById: () => ({ throwIfNotFound: async () => ({ email: EMAIL }) }),
      }),
    };
    const create = new CreateWorkspaceService(
      {} as any,
      knex as any,
      {} as any,
      {} as any,
      queue as any,
      users as any,
      service,
    );
    await expect(create.createWorkspace(1, {} as any)).rejects.toHaveProperty(
      'errorType',
    );
    expect(knex.transaction).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });
});
