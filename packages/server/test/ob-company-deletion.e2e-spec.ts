// Evenbooks: deleting a company, from the request to its database.
import { Logger } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Queue } from 'bullmq';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import * as request from 'supertest';
import { DeleteWorkspaceService } from '@/modules/EE/Workspaces/commands/DeleteWorkspace.service';
import { DeleteWorkspaceProcessor } from '@/modules/EE/Workspaces/processors/DeleteWorkspace.processor';
import {
  COMPANY_DELETION_SWEEP,
  CompanyDeletionSweep,
} from '@/modules/ob/CompanyDeletion/CompanyDeletionSweep.service';
import { DeleteWorkspaceQueue } from '@/modules/EE/Workspaces/Workspaces.types';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import { TenantDBManager } from '@/modules/TenantDBManager/TenantDBManager';
import { app } from './init-app-test';

const migration = require('../src/database/system/migrations/20261224000004_ob_tenant_delete_rules.js');

const DAY = 24 * 60 * 60 * 1000;
const PASSWORD = 'Deletion-Test-9431';
const OWNED = [
  'subscription_plan_subscriptions',
  'api_keys',
  'user_invites',
  'imports',
  'plaid_items',
];

interface Company {
  id: number;
  organizationId: string;
}
interface Owner extends Company {
  userId: number;
  email: string;
  token: string;
}

describe('Deleting a company (e2e)', () => {
  let knex: Knex;
  let queue: Queue;
  let sweep: CompanyDeletionSweep;
  let n = 0;
  /** What was put on the queue. Not run by the app's own worker. */
  let add: jest.SpyInstance;

  const unique = () => `${Date.now()}-${++n}`;
  const http = () => request(app.getHttpServer());
  const companyRow = ({ id }: Company) => knex('tenants').where({ id }).first();
  const userRow = (id: number) => knex('users').where({ id }).first();
  const databaseOf = ({ organizationId }: Company) =>
    app
      .get(TenantDBManager, { strict: false })
      .getDatabaseName({ organizationId } as any);
  const databaseExists = async (company: Company) => {
    const [rows] = await knex.raw(
      'SELECT 1 FROM information_schema.schemata WHERE schema_name = ?',
      [databaseOf(company)],
    );
    return rows.length > 0;
  };

  const signup = async (): Promise<Owner> => {
    const email = `delete-${unique()}@example.com`;
    await http()
      .post('/auth/signup')
      .send({ firstName: 'D', lastName: 'T', email, password: PASSWORD })
      .expect(201);
    const { body } = await signin(email);
    return {
      id: body.tenant_id,
      organizationId: body.organization_id,
      userId: body.user_id,
      email,
      token: body.access_token,
    };
  };
  const signin = (email: string) =>
    http().post('/auth/signin').send({ email, password: PASSWORD });

  /** Another company of the user, with a database that has something in it. */
  const addCompany = async (userId: number, fields = {}): Promise<Company> => {
    const organizationId = `del${unique().replace('-', 'x')}`;
    const [id] = await knex('tenants').insert({
      organizationId,
      initializedAt: new Date(),
      ...fields,
    });
    await knex('user_tenants').insert({ userId, tenantId: id, role: 'owner' });
    await knex('tenants_metadata').insert({ tenantId: id, name: 'Deleted Co' });
    const company = { id, organizationId };
    await knex.raw(`CREATE DATABASE ${databaseOf(company)}`);
    await knex.raw(`CREATE TABLE ${databaseOf(company)}.books (id INT)`);
    return company;
  };
  const subscribe = (tenantId: number, fields = {}) =>
    knex('subscription_plan_subscriptions').insert({
      tenantId,
      slug: 'main',
      ...fields,
    });
  const PAID = { stripeSubscriptionId: 'sub_1', stripeStatus: 'active' };

  const ask = (owner: Owner, company: Company) =>
    http()
      .delete(`/workspaces/${company.organizationId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .set('organization-id', owner.organizationId);
  /** Runs the job as the worker does. Resolves to the error it fails with. */
  const runJob = async (
    owner: Owner,
    company: Company,
    attempt = { attemptsMade: 0, opts: {} },
    names: object = { tenantId: company.id, databaseName: databaseOf(company) },
  ) => {
    const cls = app.get(ClsService, { strict: false });
    const data = {
      organizationId: company.organizationId,
      userId: owner.userId,
      ...names,
    };
    return cls.run(async () => {
      const processor = await app.resolve(DeleteWorkspaceProcessor, undefined, {
        strict: false,
      });
      return processor.process({ id: '1', data, ...attempt } as any).then(
        () => null,
        (error) => error,
      );
    });
  };

  beforeAll(async () => {
    knex = app.get<Knex>(SystemKnexConnection, { strict: false });
    queue = app.get<Queue>(getQueueToken(DeleteWorkspaceQueue), {
      strict: false,
    });
    sweep = app.get(CompanyDeletionSweep, { strict: false });
    // With `add` mocked no company has a job, so it would release them all.
    app
      .get(SchedulerRegistry, { strict: false })
      .deleteCronJob(COMPANY_DELETION_SWEEP);
    await sweep.sweep();
  });
  beforeEach(() => {
    add = jest.spyOn(queue, 'add').mockResolvedValue({ id: '1' } as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it('removes everything of the company, and nothing of another', async () => {
    const owner = await signup();
    const company = await addCompany(owner.userId);
    for (const { id } of [company, owner]) {
      await subscribe(id, { endsAt: new Date(Date.now() + DAY) });
      await knex('api_keys').insert({
        keyHash: unique().padEnd(64, '0'),
        keyPrefix: 'bc_test',
        name: 'Test',
        userId: owner.userId,
        tenantId: id,
      });
      await knex('user_invites').insert({ tenantId: id, token: unique() });
      await knex('imports').insert({ tenantId: id, importId: unique() });
      await knex('plaid_items').insert({ tenantId: id, plaidItemId: 'x' });
    }
    await ask(owner, company).expect(200);
    expect(await companyRow(company)).toMatchObject({ isDeleting: 1 });
    expect(add).toHaveBeenCalledWith(
      'delete-workspace',
      {
        organizationId: company.organizationId,
        userId: owner.userId,
        tenantId: company.id,
        databaseName: databaseOf(company),
      },
      { attempts: 5, backoff: { type: 'exponential', delay: 10000 } },
    );

    expect(await runJob(owner, company)).toBeNull();
    expect(await companyRow(company)).toBeUndefined();
    expect(await databaseExists(company)).toBe(false);
    for (const table of [...OWNED, 'user_tenants', 'tenants_metadata']) {
      expect(await knex(table).where({ tenantId: company.id })).toEqual([]);
    }
    for (const table of OWNED) {
      const kept = await knex(table).where({ tenantId: owner.id });
      expect(kept.length).toBeGreaterThan(0);
    }
    expect(await companyRow(owner)).toMatchObject({ isDeleting: 0 });
  });

  describe('the users of the company', () => {
    it('go to another company they are a member of', async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId);
      await knex('users')
        .where({ id: owner.userId })
        .update({ tenantId: company.id, defaultTenantId: company.id });
      await ask(owner, company).expect(200);
      expect(await runJob(owner, company)).toBeNull();

      expect(await userRow(owner.userId)).toMatchObject({
        tenantId: owner.id,
        defaultTenantId: null,
      });
      const { status, body } = await signin(owner.email);
      expect([status, body.organization_id]).toEqual([
        201,
        owner.organizationId,
      ]);
    });

    it('have none after their only company, and get into no other', async () => {
      const owner = await signup();
      const member = await signup();
      const company = await addCompany(owner.userId);
      await knex('user_tenants').where({ userId: member.userId }).del();
      await knex('user_tenants').insert({
        userId: member.userId,
        tenantId: company.id,
        role: 'member',
      });
      await knex('users')
        .where({ id: member.userId })
        .update({ tenantId: company.id });
      await ask(owner, company).expect(200);
      expect(await runJob(owner, company)).toBeNull();

      expect(await userRow(member.userId)).toMatchObject({ tenantId: null });
      expect((await signin(member.email)).status).toBe(401);
      // The session from before still works, for nothing.
      const get = (path: string, organizationId?: string) => {
        const call = http()
          .get(path)
          .set('Authorization', `Bearer ${member.token}`);
        return organizationId
          ? call.set('organization-id', organizationId)
          : call;
      };
      const list = await get('/workspaces');
      expect([list.status, list.body]).toEqual([200, []]);
      for (const { organizationId } of [company, owner]) {
        expect((await get('/accounts', organizationId)).status).toBe(401);
      }

      // Back in a company, they can sign in to it.
      await knex('user_tenants').insert({
        userId: member.userId,
        tenantId: owner.id,
        role: 'member',
      });
      const { status, body } = await signin(member.email);
      expect([status, body.organization_id]).toEqual([
        201,
        owner.organizationId,
      ]);
      const switched = await get('/workspaces');
      expect(switched.body).toHaveLength(1);
    });
  });

  describe('a paid subscription', () => {
    it('refuses the request', async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId);
      await subscribe(company.id, PAID);
      const { status, body } = await ask(owner, company);
      expect(status).toBe(400);
      expect(body.errors[0]).toMatchObject({
        type: 'WORKSPACE_HAS_ACTIVE_SUBSCRIPTION',
        message: expect.stringMatching(/Cancel the subscription/),
      });
      expect(add).not.toHaveBeenCalled();
      expect(await companyRow(company)).toMatchObject({ isDeleting: 0 });
    });

    it('that came after the request stops the job, and nothing is lost', async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId);
      await ask(owner, company).expect(200);
      await subscribe(company.id, PAID);
      expect(await runJob(owner, company)).toMatchObject({
        name: 'UnrecoverableError',
        message: expect.stringMatching(/Cancel the subscription/),
      });
      expect(await companyRow(company)).toMatchObject({ isDeleting: 0 });
      expect(await databaseExists(company)).toBe(true);
    });

    it('that has ended does not', async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId);
      await subscribe(company.id, { ...PAID, stripeStatus: 'canceled' });
      await ask(owner, company).expect(200);
      expect(await runJob(owner, company)).toBeNull();
      expect(await companyRow(company)).toBeUndefined();
    });
  });

  describe('when it fails', () => {
    it('gives the company back if the job cannot be added', async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId);
      add.mockRejectedValueOnce(new Error('no queue'));
      expect((await ask(owner, company)).status).toBe(500);
      expect(await companyRow(company)).toMatchObject({ isDeleting: 0 });
      // It was added after all: it does nothing, and the next request works.
      expect(await runJob(owner, company)).toBeNull();
      expect(await databaseExists(company)).toBe(true);
      await ask(owner, company).expect(200);
    });

    it('gives the company back if adding the job takes too long', async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId);
      add.mockImplementationOnce(() => new Promise(() => {}));
      expect((await ask(owner, company)).status).toBe(500);
      expect(await companyRow(company)).toMatchObject({ isDeleting: 0 });
      await ask(owner, company).expect(200);
    }, 30000);

    it('marks the company only once its job is added', async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId);
      let atAdd: unknown;
      add.mockImplementationOnce(async () => {
        atAdd = await companyRow(company);
        return { id: '1' };
      });
      await ask(owner, company).expect(200);
      expect(atAdd).toMatchObject({ isDeleting: 0 });
      expect(await companyRow(company)).toMatchObject({ isDeleting: 1 });
    });

    it('keeps the row and the books if the row cannot be deleted', async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId);
      await ask(owner, company).expect(200);
      // A key without a rule, as the ones before the migration.
      const blocker = `ob_test_blocker_${n}`;
      await knex.raw(
        `CREATE TABLE ${blocker} (tenant_id BIGINT UNSIGNED,
          FOREIGN KEY (tenant_id) REFERENCES TENANTS (id))`.replace(
          'TENANTS',
          await tenantsTable(),
        ),
      );
      try {
        await knex.raw(`INSERT INTO ${blocker} VALUES (?)`, [company.id]);
        expect(await runJob(owner, company)).toBeInstanceOf(Error);
      } finally {
        await knex.raw(`DROP TABLE ${blocker}`);
      }
      expect(await companyRow(company)).toMatchObject({ isDeleting: 0 });
      expect(await databaseExists(company)).toBe(true);
      expect(
        await knex('user_tenants').where({ tenantId: company.id }),
      ).toHaveLength(1);
    });

    it('keeps a company marked when its database is gone', async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId);
      await ask(owner, company).expect(200);
      await knex.raw(`DROP DATABASE ${databaseOf(company)}`);
      jest
        .spyOn(DeleteWorkspaceService.prototype, 'deleteWorkspace')
        .mockRejectedValue(new Error('x'));
      expect(await runJob(owner, company)).toBeInstanceOf(Error);
      expect(await companyRow(company)).toMatchObject({ isDeleting: 1 });
    });

    it('tries the drop again, and names the database after the last failure', async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId);
      await ask(owner, company).expect(200);
      const error = jest.spyOn(Logger.prototype, 'error');
      let rowAtDrop: unknown = 'not dropped';
      const drop = jest
        .spyOn(TenantDBManager.prototype, 'dropDatabaseOf')
        .mockImplementation(async () => {
          rowAtDrop = await companyRow(company);
          throw new Error('no drop');
        });
      const left = () =>
        error.mock.calls.filter(([text]) =>
          String(text).includes(`${databaseOf(company)} of the deleted`),
        );
      const opts = { attempts: 5 };
      expect(
        await runJob(owner, company, { attemptsMade: 0, opts }),
      ).toMatchObject({ message: 'no drop' });
      expect(left()).toEqual([]);
      // The deletion is committed before anything is dropped.
      expect(rowAtDrop).toBeUndefined();
      expect(
        await runJob(owner, company, { attemptsMade: 4, opts }),
      ).toMatchObject({ message: 'no drop' });
      expect(left()).toHaveLength(1);
      drop.mockRestore();
      expect(await databaseExists(company)).toBe(true);
      expect(
        await runJob(owner, company, { attemptsMade: 1, opts }),
      ).toBeNull();
      expect(await databaseExists(company)).toBe(false);
      // Nothing is left to do.
      expect(await runJob(owner, company)).toBeNull();
      expect(left()).toHaveLength(1);
    });
  });

  describe('a job whose company is gone', () => {
    /** Only the database is left, as after a crash before the drop. */
    const leaveDatabase = async (owner: Owner) => {
      const company = await addCompany(owner.userId);
      await knex('tenants_metadata').where({ tenantId: company.id }).del();
      await knex('tenants').where({ id: company.id }).del();
      return company;
    };
    const names = (company: Company, fields = {}) => ({
      tenantId: company.id,
      databaseName: databaseOf(company),
      ...fields,
    });
    const first = { attemptsMade: 0, opts: {} };
    let error: jest.SpyInstance;
    beforeEach(() => {
      error = jest.spyOn(Logger.prototype, 'error');
    });
    const expectKept = async (company: Company) => {
      expect(await databaseExists(company)).toBe(true);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(databaseOf(company)),
      );
      await knex.raw(`DROP DATABASE ${databaseOf(company)}`);
    };

    it('drops its database', async () => {
      const owner = await signup();
      const company = await leaveDatabase(owner);
      expect(await runJob(owner, company)).toBeNull();
      expect(await databaseExists(company)).toBe(false);
    });

    it('keeps a database that another company uses', async () => {
      const owner = await signup();
      const company = await leaveDatabase(owner);
      // A dash can't be in the name, so it is the same.
      const organizationId = `${company.organizationId}-`;
      const [id] = await knex('tenants').insert({ organizationId });
      expect(databaseOf({ id, organizationId })).toBe(databaseOf(company));
      expect(await runJob(owner, company)).toBeNull();
      await expectKept(company);
    });

    it('keeps it when the id is of another company', async () => {
      const owner = await signup();
      const company = await leaveDatabase(owner);
      const job = names(company, { tenantId: owner.id });
      expect(await runJob(owner, company, first, job)).toBeNull();
      await expectKept(company);
    });

    it('keeps it when the name in the job is not the one it has', async () => {
      const owner = await signup();
      const company = await leaveDatabase(owner);
      const job = names(company, { databaseName: databaseOf(owner) });
      expect(await runJob(owner, company, first, job)).toBeNull();
      await expectKept(company);
    });

    it('keeps it when the job is from before it named the database', async () => {
      const owner = await signup();
      const company = await leaveDatabase(owner);
      expect(await runJob(owner, company, first, {})).toMatchObject({
        name: 'UnrecoverableError',
      });
      await expectKept(company);
    });
  });

  it('runs a job from before it named the database', async () => {
    const owner = await signup();
    const company = await addCompany(owner.userId);
    await ask(owner, company).expect(200);
    const first = { attemptsMade: 0, opts: {} };
    expect(await runJob(owner, company, first, {})).toBeNull();
    expect(await companyRow(company)).toBeUndefined();
    expect(await databaseExists(company)).toBe(false);
  });

  describe('the sweep', () => {
    const marked = async () => {
      const owner = await signup();
      const company = await addCompany(owner.userId, { isDeleting: true });
      return { owner, company };
    };

    it('gives back a company without a job, and works again after that', async () => {
      const { owner, company } = await marked();
      await sweep.sweep();
      expect(await companyRow(company)).toMatchObject({ isDeleting: 0 });
      await ask(owner, company).expect(200);
    });

    it('keeps one whose job waits in the real queue', async () => {
      const { owner, company } = await marked();
      add.mockRestore();
      // Delayed, as for a suspended company or the next attempt. The worker of
      // the app does not take it.
      const job = await queue.add(
        'delete-workspace',
        { organizationId: company.organizationId, userId: owner.userId },
        { delay: 60 * 60 * 1000 },
      );
      try {
        await sweep.sweep();
        expect(await companyRow(company)).toMatchObject({ isDeleting: 1 });
      } finally {
        await job.remove();
      }
      await sweep.sweep();
      expect(await companyRow(company)).toMatchObject({ isDeleting: 0 });
    });

    it('keeps it when the queue cannot be read', async () => {
      const { company } = await marked();
      jest.spyOn(queue, 'getJobs').mockRejectedValue(new Error('no redis'));
      await sweep.sweep();
      expect(await companyRow(company)).toMatchObject({ isDeleting: 1 });
      jest.restoreAllMocks();
      await sweep.sweep();
    });

    it('keeps one whose job was added while it looked', async () => {
      const { company } = await marked();
      jest
        .spyOn(queue, 'getJobs')
        .mockResolvedValueOnce([])
        .mockResolvedValue([{ data: company } as any]);
      await sweep.sweep();
      expect(await companyRow(company)).toMatchObject({ isDeleting: 1 });
      jest.restoreAllMocks();
      await sweep.sweep();
    });
  });

  const tenantsTable = async (): Promise<string> => {
    const [rows] = await knex.raw(
      `SELECT table_name AS n FROM information_schema.tables
        WHERE table_schema = DATABASE() AND LOWER(table_name) = 'tenants'`,
    );
    return rows[0].n ?? rows[0].N;
  };

  describe('the delete rules', () => {
    const rules = async () => {
      const [rows] = await knex.raw(
        `SELECT LOWER(table_name) AS t, delete_rule AS d, LOWER(constraint_name) AS c
          FROM information_schema.referential_constraints
          WHERE constraint_schema = DATABASE()
            AND LOWER(referenced_table_name) = 'tenants'`,
      );
      return Object.fromEntries(
        rows.map((row: any) => [
          row.t ?? row.T,
          [row.d ?? row.D, row.c ?? row.C],
        ]),
      );
    };

    it('cover every table with a key to the companies', async () => {
      const all = await rules();
      for (const table of OWNED) expect(all[table][0]).toBe('CASCADE');
      expect(all.users[0]).toBe('SET NULL');
      for (const [rule] of Object.values(all) as string[][]) {
        expect(['CASCADE', 'SET NULL']).toContain(rule);
      }
    });

    it('go back and forth, over rows of a company that is gone', async () => {
      const owner = await signup();
      const before = await rules();
      const GONE = 999999999;
      try {
        await migration.down(knex);
        await migration.down(knex);
        const old = await rules();
        for (const table of [...OWNED, 'users']) {
          expect(['RESTRICT', 'NO ACTION']).toContain(old[table][0]);
        }
        await knex.transaction(async (trx) => {
          await trx.raw('SET foreign_key_checks = 0');
          await trx('imports').insert({ tenantId: GONE });
          await trx('users')
            .where({ id: owner.userId })
            .update({ tenantId: GONE });
          await trx.raw('SET foreign_key_checks = 1');
        });
      } finally {
        await migration.up(knex);
      }
      await migration.up(knex);
      expect(await rules()).toEqual(before);
      expect(await knex('imports').where({ tenantId: GONE })).toEqual([]);
      expect(await userRow(owner.userId)).toMatchObject({ tenantId: null });
    });
  });
});
