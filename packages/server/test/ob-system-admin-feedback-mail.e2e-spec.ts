import request = require('supertest');
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Knex } from 'knex';
import { AppModule } from '../src/modules/App/App.module';
import { TwoFactorService } from '../src/modules/Auth/two-factor/TwoFactor.service';
import { generateTotpCode } from '../src/modules/Auth/two-factor/totp';
import { MAIL_TEST_TRANSPORT_FACTORY } from '../src/modules/ob/SystemAdmin/SystemMail.service';
import { FEEDBACK_ISSUE_CLIENT } from '../src/modules/ob/Feedback/Feedback.service';
import { GithubIssueError } from '../src/modules/ob/Feedback/GithubIssueClient';
import {
  MailFailuresService,
  MAX_MAIL_FAILURES,
} from '../src/modules/ob/MailFailures/MailFailures.service';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';

/**
 * Feedback and mail of the system admin API (docs/evenbooks/SYSTEM_ADMIN.md)
 * in the whole app, with the real database, queue and rate limit. Only GitHub
 * and the mail server are replaced.
 */
const migration = require('../src/database/system/migrations/20261225000001_ob_mail_failures.js');

const PASSWORD = 'System-admin-test-1';
const HOST = 'admin.example.com';
const IP = '203.0.113.7';
const VARIABLES = [
  'SYSTEM_ADMIN_EMAILS',
  'SYSTEM_ADMIN_HOST',
  'SYSTEM_ADMIN_ALLOWED_IPS',
  'FEEDBACK_GITHUB_TOKEN',
  'FEEDBACK_GITHUB_REPO',
];
const savedEnv = VARIABLES.map((name) => [name, process.env[name]] as const);

type User = {
  id: number;
  email: string;
  tenantId: number;
  organizationId: string;
  token: string;
};
let app: NestExpressApplication;
let knex: Knex;
let admin: User;
// The test mail has its own transport; the spec's factory hands out this stub.
const sendMail = jest.fn();
const opened: string[] = [];
const spies: jest.SpyInstance[] = [];
const createIssue = jest.fn();

const http = () => request(app.getHttpServer());

const signup = async (): Promise<User> => {
  const email = `system-admin-mail-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const res = await http()
    .post('/api/auth/signup')
    .send({ firstName: 'Test', lastName: 'Admin', email, password: PASSWORD })
    .expect(201);
  const id = Number(res.body.user_id);
  await knex('users').where({ id }).update({ verified: true });

  const twoFactor = app.get(TwoFactorService);
  const { secret } = await twoFactor.startSetup(id);
  await twoFactor.confirmSetup(id, generateTotpCode(secret));
  // The session must be from a later second than the set-up.
  await knex('users_two_factor')
    .where({ userId: id })
    .update({ enabledAt: new Date(Date.now() - 60 * 1000) });

  const first = await http()
    .post('/api/auth/signin')
    .send({ email, password: PASSWORD })
    .expect(201);
  const signedIn = await http()
    .post('/api/auth/signin/2fa')
    .send({
      challenge_token: first.body.challenge_token,
      code: generateTotpCode(secret, Date.now() + 30 * 1000),
    })
    .expect((r) => expect(r.body.access_token).toBeTruthy());

  return {
    id,
    email,
    tenantId: Number(res.body.tenant_id),
    organizationId: String(res.body.organization_id),
    token: String(signedIn.body.access_token),
  };
};

const headers = () => ({
  Host: HOST,
  'X-Forwarded-For': IP,
  Authorization: `Bearer ${admin.token}`,
});
const get = (path: string) => http().get(path).set(headers());
const post = (path: string, body: object = {}) =>
  http().post(path).set(headers()).send(body);

const auditCodes = async (action: string) =>
  (await knex('ob_system_audit').where({ userId: admin.id, action })).map(
    (row: any) => row.refusalCode ?? row.outcome,
  );

const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Waited too long');
};

beforeAll(async () => {
  for (const driver of [require('mysql'), require('mysql2')]) {
    const connect = driver.createConnection;
    spies.push(
      jest
        .spyOn(driver, 'createConnection')
        .mockImplementation((config: any) => {
          opened.push(String(config?.database));
          return connect(config);
        }),
    );
  }
  const fixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(FEEDBACK_ISSUE_CLIENT)
    .useValue({ createIssue })
    .overrideProvider(MAIL_TEST_TRANSPORT_FACTORY)
    .useValue(() => ({ sendMail, close: jest.fn() }))
    .compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  app.setGlobalPrefix('/api');
  app.set('trust proxy', 1);
  await app.init();
  knex = app.get<Knex>(SystemKnexConnection);
  sendMail.mockResolvedValue({ rejected: [] });

  admin = await signup();
  Object.assign(process.env, {
    SYSTEM_ADMIN_EMAILS: `${admin.id}:${admin.email}`,
    SYSTEM_ADMIN_HOST: HOST,
    SYSTEM_ADMIN_ALLOWED_IPS: `${IP}/32`,
    FEEDBACK_GITHUB_TOKEN: 'test-github-secret',
    FEEDBACK_GITHUB_REPO: 'owner/name',
  });
  opened.length = 0;
});

afterAll(async () => {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (admin) await knex('ob_feedback').where({ userId: admin.id }).del();
  spies.forEach((spy) => spy.mockRestore());
  await app?.close();
});

describe('System admin feedback and mail (e2e)', () => {
  const addFeedback = async (row: object = {}): Promise<number> => {
    const [id] = await knex('ob_feedback').insert({
      tenantId: admin.tenantId,
      userId: admin.id,
      kind: 'problem',
      message: 'It broke',
      page: '/invoices/:id',
      appVersion: '1.0.0',
      reference: 'abcdef0123456789',
      status: 'failed',
      attempts: 5,
      lastError: 'github_401',
      createdAt: new Date(),
      updatedAt: new Date(),
      ...row,
    });
    return Number(id);
  };
  const feedbackRow = (id: number) =>
    knex('ob_feedback').where({ id }).first() as any;

  beforeEach(() => {
    createIssue.mockReset().mockResolvedValue({ number: 31 });
  });

  it('lists the feedback, newest first', async () => {
    const older = await addFeedback();
    const newer = await addFeedback({ status: 'unknown', attempts: 1 });
    const res = await get('/api/ob/system/feedback?page_size=2').expect(200);

    expect(res.body.feedback.map((row: any) => row.id)).toEqual([newer, older]);
    expect(res.body).toMatchObject({
      sending_configured: true,
      page: 1,
      page_size: 2,
      total: expect.any(Number),
    });
    expect(Object.keys(res.body.feedback[0]).sort()).toEqual([
      'app_version',
      'attempts',
      'can_resend',
      'company_id',
      'created_at',
      'id',
      'issue_number',
      'kind',
      'last_error',
      'message',
      'page',
      'reference',
      'sent_at',
      'state',
      'updated_at',
      'user_id',
    ]);
    expect(res.text).not.toContain('secret');
    const next = await get('/api/ob/system/feedback?page=2&page_size=1');
    expect(next.body.feedback[0].id).toBe(older);
  });

  it('opens one issue for resends that arrive together', async () => {
    const id = await addFeedback();
    const answers = await Promise.all(
      Array.from({ length: 4 }, () =>
        post(`/api/ob/system/feedback/${id}/resend`, { attempts: 5 }),
      ),
    );
    expect(answers.map((res) => res.status).sort()).toEqual([
      200, 409, 409, 409,
    ]);
    await until(async () => (await feedbackRow(id)).status === 'sent');
    expect(createIssue).toHaveBeenCalledTimes(1);

    const late = await post(`/api/ob/system/feedback/${id}/resend`, {
      attempts: 5,
    }).expect(409);
    expect(late.body.errors[0].type).toBe('ALREADY_SENT');
    const codes = await auditCodes('feedback.resend');
    expect(codes.filter((code) => code === 'allowed')).toHaveLength(1);
    expect(codes).toHaveLength(5);
  });

  it('does not send an unknown outcome again by a repeated click', async () => {
    const id = await addFeedback({ status: 'unknown', attempts: 1 });
    const path = `/api/ob/system/feedback/${id}/resend`;
    const unchecked = await post(path, { attempts: 1 }).expect(409);
    expect(unchecked.body.errors[0].type).toBe('CHECK_REQUIRED');

    createIssue.mockRejectedValue(
      new GithubIssueError('github_timeout', false, true),
    );
    await post(path, { attempts: 1, checked: true }).expect(200);
    await until(
      async () =>
        createIssue.mock.calls.length === 1 &&
        (await feedbackRow(id)).status === 'unknown',
    );
    // The same request once more, after the send it started is over.
    const again = await post(path, { attempts: 1, checked: true }).expect(409);
    expect(again.body.errors[0].type).toBe('FEEDBACK_CHANGED');
    expect(createIssue).toHaveBeenCalledTimes(1);
  });

  it('sends the test to the own address, a few times only', async () => {
    sendMail.mockRejectedValueOnce(
      Object.assign(new Error(`550 ${admin.email} refused`), {
        code: 'EENVELOPE',
        responseCode: 550,
      }),
    );
    const failed = await post('/api/ob/system/mail/test').expect(422);
    expect(failed.body.errors[0].type).toBe('MAIL_ADDRESS_REFUSED');
    expect(failed.text).not.toContain(admin.email);

    sendMail.mockResolvedValue({ rejected: [] });
    const answers = await Promise.all(
      Array.from({ length: 4 }, () =>
        post('/api/ob/system/mail/test', { to: 'other@example.com' }),
      ),
    );
    // Three in a window, or a few more when the test runs into the next one.
    expect(answers.some((res) => res.status === 429)).toBe(true);
    expect(answers.some((res) => res.status === 200)).toBe(true);
    for (const [options] of sendMail.mock.calls) {
      expect((options as any).to).toBe(admin.email);
    }

    await until(async () => {
      const [last] = (await get('/api/ob/system/mail').expect(200)).body
        .failures;
      return last?.error_code === 'MAIL_ADDRESS_REFUSED';
    });
    const res = await get('/api/ob/system/mail').expect(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'configured',
      'failures',
      'from_domain',
      'host',
      'port',
      'secure',
    ]);
    expect(res.body.failures[0]).toEqual({
      failed_at: expect.any(String),
      error_code: 'MAIL_ADDRESS_REFUSED',
      smtp_status: 550,
      recipient_domain: 'example.com',
    });
    expect(res.text).not.toContain(admin.email);
    expect(await auditCodes('mail.test')).toEqual(
      expect.arrayContaining([
        'allowed',
        'MAIL_ADDRESS_REFUSED',
        'TOO_MANY_TESTS',
      ]),
    );
  });

  it('has opened no company database', () => {
    const prefix = app.get(ConfigService).get('tenantDatabase.dbNamePrefix');
    expect(prefix).toBeTruthy();
    expect(opened.filter((name) => name.startsWith(prefix))).toEqual([]);
  });

  it('keeps the newest failures only; the migration is repeatable', async () => {
    const failures = app.get(MailFailuresService);
    const [{ id: lastId }] = await failures.findLast(1);
    await knex('ob_mail_failures').insert(
      Array.from({ length: MAX_MAIL_FAILURES + 20 }, () => ({
        errorCode: 'MAIL_FAILED',
        createdAt: new Date(),
      })),
    );
    await failures.record({ code: 'EDNS' }, 'a@b.example');
    const kept = await failures.findLast(1000);
    expect(kept.length).toBeLessThanOrEqual(MAX_MAIL_FAILURES);
    expect(kept[0].errorCode).toBe('MAIL_CONNECTION_FAILED');
    expect(kept.some((row) => row.id === lastId)).toBe(false);

    await migration.down(knex);
    try {
      // Not there: the send is not affected.
      await failures.record({ code: 'EDNS' }, 'a@b.example');
    } finally {
      await migration.up(knex);
    }
    await migration.up(knex);
    expect(await failures.findLast(1)).toEqual([]);
    await failures.record({ code: 'EDNS' }, 'a@b.example');
    expect(await failures.findLast(1)).toHaveLength(1);
  });
});
