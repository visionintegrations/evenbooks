import knexFactory from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { FeedbackService } from './Feedback.service';
import { GithubIssueError } from './GithubIssueClient';
import { ObFeedback } from './models/ObFeedback.model';

/**
 * Runs the service through the real Objection model and the real knex query
 * builder (so a query Objection refuses, such as two writes in one query,
 * fails here). Only the database driver is replaced: each statement is
 * recorded and answered by `answer`.
 */
type Stmt = { sql: string; bindings: any[] };

function harness(answer: (s: Stmt) => any) {
  const log: Stmt[] = [];
  const knex = knexFactory({ client: 'mysql2', ...knexSnakeCaseMappers() });
  const client: any = knex.client;
  client.acquireConnection = async () => ({});
  client.releaseConnection = async () => undefined;
  client._query = async (_c: any, obj: any) => {
    const stmt = { sql: obj.sql as string, bindings: obj.bindings as any[] };
    log.push(stmt);
    obj.response = [answer(stmt), []];
    return obj;
  };
  class Model extends ObFeedback {}
  Model.knex(knex);
  const issue = { createIssue: jest.fn() };
  const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const service = new FeedbackService(
    Model as any,
    issue as any,
    () => ({ FEEDBACK_GITHUB_TOKEN: 't', FEEDBACK_GITHUB_REPO: 'a/b' }),
    {} as any,
    {} as any,
    { consume: jest.fn().mockResolvedValue('ok') } as any,
    queue as any,
  );
  return { log, service, issue, queue };
}

const row = {
  id: 7,
  kind: 'problem',
  message: 'It broke \\u{1f600}',
  page: '/invoices/:id',
  app_version: '1.0.0',
  reference: 'abcdef0123456789',
  status: 'sending',
  attempts: 1,
  issue_number: null,
};
const ok = (affectedRows = 1) => ({ affectedRows });
const updates = (log: Stmt[]) => log.filter((s) => /^update/i.test(s.sql));

describe('FeedbackService through Objection and knex', () => {
  it('send(): claim is one patch with attempts + 1, then posting, then sent', async () => {
    const h = harness((s) => (/^select/i.test(s.sql) ? [row] : ok()));
    h.issue.createIssue.mockResolvedValue({ number: 31 });
    await h.service.send(7);
    const u = updates(h.log);
    expect(u).toHaveLength(3);
    expect(u[0].sql).toMatch(/`attempts` = attempts \+ 1/);
    expect(u[0].bindings).toContain('sending');
    expect(u[1].bindings).toContain('posting');
    expect(u[2].bindings).toEqual(expect.arrayContaining(['sent', 31]));
    const body = h.issue.createIssue.mock.calls[0][0].body as string;
    expect(body).toContain('_Reference: abcdef0123456789_');
    expect(body).toContain('It broke \u{1F600}');
  });

  it('send(): a row nobody can claim sends nothing', async () => {
    const h = harness(() => ok(0));
    await h.service.send(7);
    expect(h.issue.createIssue).not.toHaveBeenCalled();
  });

  it('send(): a failure saving the issue number never resends', async () => {
    let n = 0;
    const h = harness((s) => {
      if (/^select/i.test(s.sql)) return [row];
      n += 1;
      if (n === 3) throw new Error('db gone');
      return ok();
    });
    h.issue.createIssue.mockResolvedValue({ number: 31 });
    await expect(h.service.send(7)).resolves.toBeUndefined();
    expect(h.issue.createIssue).toHaveBeenCalledTimes(1);
    const last = updates(h.log).pop()!;
    expect(last.bindings).toEqual(expect.arrayContaining(['unknown', 31]));
  });

  it('send(): an outcome that may have created the issue goes to unknown, not retry', async () => {
    const h = harness((s) => (/^select/i.test(s.sql) ? [row] : ok()));
    h.issue.createIssue.mockRejectedValue(
      new GithubIssueError('network_unknown', false, true),
    );
    await expect(h.service.send(7)).resolves.toBeUndefined();
    const last = updates(h.log).pop()!;
    expect(last.bindings).toEqual(
      expect.arrayContaining(['unknown', 'network_unknown']),
    );
  });

  it('send(): a retryable failure goes back to pending and carries Retry-After', async () => {
    const h = harness((s) => (/^select/i.test(s.sql) ? [row] : ok()));
    h.issue.createIssue.mockRejectedValue(
      new GithubIssueError('github_429', true, false, 5000),
    );
    await expect(h.service.send(7)).rejects.toMatchObject({
      retryable: true,
      retryAfterMs: 5000,
    });
    expect(updates(h.log).pop()!.bindings).toContain('pending');
  });

  it('sweep: reclaims stale sending and posting rows, oldest first', async () => {
    const h = harness((s) =>
      /^select/i.test(s.sql) ? [{ id: 3 }, { id: 4 }] : ok(),
    );
    expect(await h.service.resendUnsent()).toBe(2);
    const u = updates(h.log);
    expect(u[0].bindings).toContain('pending');
    expect(u[0].bindings).toContain('sending');
    expect(u[1].bindings).toEqual(
      expect.arrayContaining(['unknown', 'stale_posting', 'posting']),
    );
    const select = h.log.find((s) => /^select/i.test(s.sql))!;
    expect(select.sql).toMatch(/order by `updated_at` asc/);
    expect(select.bindings).not.toContain('unknown');
  });

  it('resend by id: moves an unknown row back to pending, then queues it', async () => {
    const h = harness((s) => (/^select/i.test(s.sql) ? [{ id: 7 }] : ok()));
    expect(await h.service.resendUnsent([7])).toBe(1);
    const unknownReset = updates(h.log).find(
      (s) => s.bindings.includes('pending') && s.bindings.includes('unknown'),
    );
    expect(unknownReset).toBeDefined();
    expect(h.queue.enqueue).toHaveBeenCalledWith(7);
  });

  it('submit(): stores an emoji safely and a reference, never the 4-byte character', async () => {
    const h = harness((s) =>
      /^insert/i.test(s.sql) ? { insertId: 1, affectedRows: 1 } : [{ id: 1 }],
    );
    await h.service.submit({
      userId: 1,
      tenantId: null,
      kind: 'idea',
      message: 'Love it \u{1F600}',
      page: '/',
    });
    const insert = h.log.find((s) => /^insert/i.test(s.sql))!;
    const text = insert.bindings.join('|');
    expect(text).toContain('Love it \\u{1f600}');
    expect(/[\ud800-\udfff]/.test(text)).toBe(false);
    expect(insert.bindings.some((b) => /^[0-9a-f]{16}$/.test(String(b)))).toBe(
      true,
    );
  });
});
