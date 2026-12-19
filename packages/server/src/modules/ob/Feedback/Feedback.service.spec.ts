import { HttpException } from '@nestjs/common';
import { FeedbackService } from './Feedback.service';
import { GithubIssueError } from './GithubIssueClient';

type Row = Record<string, any>;

/** A tiny in-memory stand-in for the objection model, enough for the service. */
function fakeModel(rows: Row[]) {
  let nextId = 1;
  const builder = (initial: (r: Row) => boolean = () => true) => {
    let pred = initial;
    let limit = Infinity;
    let patch: Row | null = null;
    let inc: [string, number] | null = null;
    const sub = (fn: (q: any) => void) => {
      const preds: Array<{ or: boolean; p: (r: Row) => boolean }> = [];
      const s: any = {
        where: (c: any, op?: any, v?: any) => {
          preds.push({ or: false, p: cond(c, op, v) });
          return s;
        },
        orWhere: (c: any, op?: any, v?: any) => {
          preds.push({ or: true, p: cond(c, op, v) });
          return s;
        },
        whereIn: (c: string, vs: any[]) => {
          preds.push({ or: false, p: (r) => vs.includes(r[c]) });
          return s;
        },
      };
      fn(s);
      return (r: Row) =>
        preds.reduce(
          (acc, x, i) =>
            i === 0 ? x.p(r) : x.or ? acc || x.p(r) : acc && x.p(r),
          true,
        );
    };
    const cond = (c: any, op?: any, v?: any): ((r: Row) => boolean) => {
      if (typeof c === 'function') return sub(c);
      if (v === undefined) return (r) => r[c] === op;
      if (op === '<') return (r) => r[c] < v;
      throw new Error('op');
    };
    const b: any = {
      where: (c: any, op?: any, v?: any) => {
        const p = cond(c, op, v);
        const old = pred;
        pred = (r) => old(r) && p(r);
        return b;
      },
      whereNull: (c: string) => {
        const old = pred;
        pred = (r) => old(r) && (r[c] === null || r[c] === undefined);
        return b;
      },
      whereIn: (c: string, vs: any[]) => {
        const old = pred;
        pred = (r) => old(r) && vs.includes(r[c]);
        return b;
      },
      orderBy: () => b,
      limit: (n: number) => {
        limit = n;
        return b;
      },
      findById: (id: number) => {
        const old = pred;
        pred = (r) => old(r) && r.id === id;
        return b;
      },
      patch: (p: Row) => {
        patch = p;
        return b;
      },
      increment: (c: string, n: number) => {
        inc = [c, n];
        return b;
      },
      insertAndFetch: async (r: Row) => {
        const row = { id: nextId++, issueNumber: null, ...r };
        rows.push(row);
        return { ...row };
      },
      then: (res: any, rej: any) => {
        const hit = rows.filter(pred).slice(0, limit);
        let out: any = hit.map((r) => ({ ...r }));
        if (patch) {
          hit.forEach((r) => {
            for (const [k, v] of Object.entries(patch as Row)) {
              r[k] =
                v && typeof v === 'object' && !(v instanceof Date)
                  ? (r[k] ?? 0) + 1
                  : v;
            }
            if (inc) r[inc[0]] = (r[inc[0]] ?? 0) + inc[1];
          });
          out = hit.length;
        }
        return Promise.resolve(out).then(res, rej);
      },
    };
    return b;
  };
  const m: any = { query: () => builder() };
  const origQuery = m.query;
  m.query = () => {
    const b = origQuery();
    const f = b.findById;
    b.findById = (id: number) => {
      const q = f(id);
      const t = q.then;
      // findById alone returns one row.
      q.then = (res: any, rej: any) =>
        t((v: any) => res(Array.isArray(v) ? v[0] : v), rej);
      return q;
    };
    return b;
  };
  return m;
}

const TOKEN = 'ghp_SECRET_TOKEN_VALUE';
const on = { FEEDBACK_GITHUB_TOKEN: TOKEN, FEEDBACK_GITHUB_REPO: 'acme/fb' };

function setup(env: Record<string, string> = on, verdict = 'ok') {
  const rows: Row[] = [];
  const client = { createIssue: jest.fn().mockResolvedValue({ number: 11 }) };
  const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const limiter = { consume: jest.fn().mockResolvedValue(verdict) };
  const service = new FeedbackService(
    fakeModel(rows),
    client as any,
    () => env,
    {} as any,
    {} as any,
    limiter as any,
    queue as any,
  );
  return { rows, client, queue, limiter, service };
}

const input = {
  userId: 5,
  tenantId: 9,
  kind: 'problem' as const,
  message: 'The invoice total looks wrong',
  page: '/invoices/42?x=1',
  appVersion: '1.0.0',
};

describe('FeedbackService', () => {
  it('is off without config and refuses to store', async () => {
    const { service, rows, queue } = setup({});
    expect(service.isEnabled()).toBe(false);
    await expect(service.submit(input)).rejects.toBeInstanceOf(HttpException);
    expect(rows).toHaveLength(0);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('validates the message length', async () => {
    const { service, rows } = setup();
    await expect(
      service.submit({ ...input, message: ' a ' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(rows).toHaveLength(0);
  });

  it('stores first (scrubbed, ids kept locally), then queues', async () => {
    const { service, rows, queue } = setup();
    await expect(service.submit(input)).resolves.toEqual({ received: true });
    expect(rows[0]).toMatchObject({
      tenantId: 9,
      userId: 5,
      page: '/invoices/:id',
      status: 'pending',
    });
    expect(queue.enqueue).toHaveBeenCalledWith(rows[0].id);
  });

  it('keeps the row when queueing fails', async () => {
    const { service, rows, queue } = setup();
    queue.enqueue.mockRejectedValue(new Error('redis down'));
    await expect(service.submit(input)).resolves.toEqual({ received: true });
    expect(rows).toHaveLength(1);
  });

  it('answers 429 with a clear message when limited, storing nothing', async () => {
    for (const verdict of ['user_limited', 'global_limited']) {
      const { service, rows } = setup(on, verdict);
      await expect(service.submit(input)).rejects.toMatchObject({
        status: 429,
      });
      expect(rows).toHaveLength(0);
    }
    const { service } = setup(on, 'error');
    await expect(service.submit(input)).rejects.toMatchObject({ status: 503 });
  });

  it('sends the issue without identity and records the number', async () => {
    const { service, rows, client } = setup();
    await service.submit(input);
    await service.send(rows[0].id);
    const sent = client.createIssue.mock.calls[0][0];
    expect(JSON.stringify(sent)).not.toMatch(/"?userId|tenant/);
    expect(sent.body).toContain('`/invoices/:id`');
    expect(rows[0]).toMatchObject({
      status: 'sent',
      issueNumber: 11,
      attempts: 1,
    });
  });

  it('never creates a second issue for a sent row', async () => {
    const { service, rows, client } = setup();
    await service.submit(input);
    await service.send(rows[0].id);
    await service.send(rows[0].id);
    await Promise.all([service.send(rows[0].id), service.send(rows[0].id)]);
    expect(client.createIssue).toHaveBeenCalledTimes(1);
  });

  it('does not send a row another worker is sending', async () => {
    const { service, rows, client } = setup();
    await service.submit(input);
    rows[0].status = 'sending';
    rows[0].updatedAt = new Date();
    await service.send(rows[0].id);
    expect(client.createIssue).not.toHaveBeenCalled();
  });

  it('posts nothing when the sending -> posting update matches no row', async () => {
    const { service, rows, client } = setup();
    await service.submit(input);
    const model = (service as any).feedbackModel;
    const orig = model.query;
    model.query = () => {
      const b = orig();
      const f = b.findById;
      b.findById = (id: number) => {
        const q = f(id);
        const t = q.then;
        q.then = (res: any, rej: any) =>
          t((v: any) => {
            rows[0].status = 'unknown';
            return res(v);
          }, rej);
        return q;
      };
      return b;
    };
    await service.send(rows[0].id);
    expect(client.createIssue).not.toHaveBeenCalled();
  });

  it('retries a retryable failure once, then one issue', async () => {
    const { service, rows, client } = setup();
    client.createIssue
      .mockRejectedValueOnce(new GithubIssueError('github_503', true))
      .mockResolvedValueOnce({ number: 12 });
    await service.submit(input);
    await expect(service.send(rows[0].id)).rejects.toBeInstanceOf(
      GithubIssueError,
    );
    expect(rows[0]).toMatchObject({
      status: 'pending',
      lastError: 'github_503',
    });
    await service.send(rows[0].id);
    expect(rows[0]).toMatchObject({
      status: 'sent',
      issueNumber: 12,
      attempts: 2,
    });
    expect(client.createIssue).toHaveBeenCalledTimes(2);
  });

  it('marks failed on the last attempt or a permanent error, and a resend works', async () => {
    const { service, rows, client, queue } = setup();
    client.createIssue.mockRejectedValueOnce(
      new GithubIssueError('github_401', false),
    );
    await service.submit(input);
    await service.send(rows[0].id);
    expect(rows[0]).toMatchObject({
      status: 'failed',
      lastError: 'github_401',
    });
    queue.enqueue.mockClear();
    expect(await service.resendUnsent([rows[0].id])).toBe(1);
    expect(queue.enqueue).toHaveBeenCalledWith(rows[0].id);
    await service.send(rows[0].id);
    expect(rows[0]).toMatchObject({ status: 'sent', issueNumber: 11 });
  });

  it('never leaks the token or GitHub text into the row or logs', async () => {
    const { service, rows, client } = setup();
    const warn = jest.spyOn((service as any).logger, 'warn');
    client.createIssue.mockRejectedValueOnce(
      Object.assign(new Error(`bad ${TOKEN}`), { response: TOKEN }),
    );
    await service.submit(input);
    await service.send(rows[0].id, true);
    expect(JSON.stringify(rows)).not.toContain(TOKEN);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN);
    expect(rows[0].lastError).toBe('unknown_error');
  });

  it('sweep queues old pending and failed rows only', async () => {
    const { service, rows, queue } = setup();
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    rows.push(
      {
        id: 1,
        status: 'pending',
        attempts: 0,
        issueNumber: null,
        updatedAt: old,
      },
      {
        id: 2,
        status: 'failed',
        attempts: 5,
        issueNumber: null,
        updatedAt: old,
      },
      {
        id: 3,
        status: 'pending',
        attempts: 0,
        issueNumber: null,
        updatedAt: new Date(),
      },
      { id: 4, status: 'sent', attempts: 1, issueNumber: 3, updatedAt: old },
    );
    expect(await service.resendUnsent()).toBe(2);
    expect(queue.enqueue.mock.calls.map((c) => c[0]).sort()).toEqual([1, 2]);
  });

  it('sweep takes a released row whose enqueue failed, even past the attempt cap', async () => {
    const { service, rows, queue } = setup();
    const old = new Date(Date.now() - 20 * 60 * 1000);
    rows.push(
      {
        id: 1,
        status: 'pending',
        attempts: 15,
        lastError: 'resend_released',
        issueNumber: null,
        updatedAt: old,
      },
      {
        id: 2,
        status: 'pending',
        attempts: 15,
        lastError: 'github_500',
        issueNumber: null,
        updatedAt: old,
      },
    );
    expect(await service.resendUnsent()).toBe(1);
    expect(queue.enqueue.mock.calls.map((c) => c[0])).toEqual([1]);
  });

  it('sweep leaves fresh sending/posting rows and moves stale ones', async () => {
    const { service, rows } = setup();
    const stale = new Date(Date.now() - 11 * 60 * 1000);
    const fresh = new Date(Date.now() - 2 * 60 * 1000);
    const mk = (id: number, status: string, updatedAt: Date) => ({
      id,
      status,
      attempts: 1,
      issueNumber: null,
      updatedAt,
    });
    rows.push(
      mk(1, 'sending', fresh),
      mk(2, 'posting', fresh),
      mk(3, 'sending', stale),
      mk(4, 'posting', stale),
    );
    await service.resendUnsent();
    expect(rows[0].status).toBe('sending');
    expect(rows[1].status).toBe('posting');
    expect(rows[3]).toMatchObject({
      status: 'unknown',
      lastError: 'stale_posting',
    });
    expect(rows[2].status).not.toBe('sending');
  });
});
