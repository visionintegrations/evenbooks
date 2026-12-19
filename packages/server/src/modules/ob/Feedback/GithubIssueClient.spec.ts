import {
  GithubIssueClient,
  GithubIssueError,
  MAX_RETRY_AFTER_MS,
  parseRetryAfter,
} from './GithubIssueClient';

const TOKEN = 'ghp_SECRET_TOKEN_VALUE';
const config = () => ({ token: TOKEN, repo: 'acme/feedback' });
const issue = { title: 't', body: 'b', labels: ['idea'] };

describe('GithubIssueClient', () => {
  it('posts to the fixed host without following redirects', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      status: 201,
      json: async () => ({ number: 7 }),
    });
    const client = new GithubIssueClient(config, fetchImpl);
    await expect(client.createIssue(issue)).resolves.toEqual({ number: 7 });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.github.com/repos/acme/feedback/issues');
    expect(init.redirect).toBe('manual');
    expect(init.signal).toBeDefined();
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('does nothing when the feature is off', async () => {
    const fetchImpl = jest.fn();
    const client = new GithubIssueClient(() => null, fetchImpl);
    await expect(client.createIssue(issue)).rejects.toMatchObject({
      retryable: false,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [503, true],
    [500, false],
    [429, true],
    [403, true],
    [401, false],
    [404, false],
    [422, false],
    [301, false],
  ])(
    'status %s retryable=%s, error holds a code only',
    async (status, retryable) => {
      const fetchImpl = jest.fn().mockResolvedValue({
        status,
        json: async () => ({ message: `leak ${TOKEN}` }),
      });
      const err = await new GithubIssueClient(config, fetchImpl)
        .createIssue(issue)
        .catch((e) => e);
      expect(err).toBeInstanceOf(GithubIssueError);
      expect(err.retryable).toBe(retryable);
      expect(JSON.stringify(err) + err.message + err.stack).not.toContain(
        TOKEN,
      );
    },
  );

  it.each([500, 502, 504])(
    'a %s may follow a created issue: one post, flagged unknown',
    async (status) => {
      const fetchImpl = jest
        .fn()
        .mockResolvedValue({ status, json: async () => ({}) });
      const err = await new GithubIssueClient(config, fetchImpl)
        .createIssue(issue)
        .catch((e) => e);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(err).toMatchObject({ retryable: false, maybeAccepted: true });
    },
  );

  it('a 503 is retried and not flagged unknown', async () => {
    const err = await new GithubIssueClient(
      config,
      jest.fn().mockResolvedValue({ status: 503, json: async () => ({}) }),
    )
      .createIssue(issue)
      .catch((e) => e);
    expect(err).toMatchObject({ retryable: true, maybeAccepted: false });
  });

  it('retries a refused connection or DNS failure: nothing was sent', async () => {
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']) {
      const fetchImpl = jest.fn().mockRejectedValue(
        Object.assign(new TypeError(`fetch failed ${TOKEN}`), {
          cause: { code },
        }),
      );
      const err = await new GithubIssueClient(config, fetchImpl)
        .createIssue(issue)
        .catch((e) => e);
      expect(err.retryable).toBe(true);
      expect(err.maybeAccepted).toBe(false);
      expect(err.message + err.stack).not.toContain(TOKEN);
    }
  });

  it('a timeout or reset may have reached GitHub: not retried, flagged unknown', async () => {
    for (const e of [
      Object.assign(new Error('timeout'), { name: 'TimeoutError' }),
      Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ECONNRESET' },
      }),
    ]) {
      const err = await new GithubIssueClient(
        config,
        jest.fn().mockRejectedValue(e),
      )
        .createIssue(issue)
        .catch((x) => x);
      expect(err.retryable).toBe(false);
      expect(err.maybeAccepted).toBe(true);
    }
  });

  it('retries 403 and reads Retry-After within a cap', async () => {
    const mk = (status: number, ra: string | null) =>
      jest.fn().mockResolvedValue({
        status,
        headers: { get: () => ra },
        json: async () => ({}),
      });
    const e403 = await new GithubIssueClient(config, mk(403, '30'))
      .createIssue(issue)
      .catch((e) => e);
    expect(e403).toMatchObject({ retryable: true, retryAfterMs: 30_000 });
    const big = await new GithubIssueClient(config, mk(429, '999999'))
      .createIssue(issue)
      .catch((e) => e);
    expect(big.retryAfterMs).toBe(MAX_RETRY_AFTER_MS);
    const none = await new GithubIssueClient(config, mk(503, 'soon'))
      .createIssue(issue)
      .catch((e) => e);
    expect(none.retryAfterMs).toBeUndefined();
    expect(
      parseRetryAfter(new Date(Date.now() + 5000).toUTCString()),
    ).toBeGreaterThan(0);
    expect(parseRetryAfter('-5')).toBeUndefined();
  });

  it('does not retry a 201 it cannot read, so no duplicate issue', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      status: 201,
      json: async () => {
        throw new Error('bad json');
      },
    });
    const err = await new GithubIssueClient(config, fetchImpl)
      .createIssue(issue)
      .catch((e) => e);
    expect(err.retryable).toBe(false);
    expect(err.maybeAccepted).toBe(true);
  });
});
