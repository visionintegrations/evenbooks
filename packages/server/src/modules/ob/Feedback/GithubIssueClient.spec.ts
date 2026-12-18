import { GithubIssueClient, GithubIssueError } from './GithubIssueClient';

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
    [500, true],
    [429, true],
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

  it('treats a network failure as retryable and hides its detail', async () => {
    const fetchImpl = jest.fn().mockRejectedValue(new Error(`boom ${TOKEN}`));
    const err = await new GithubIssueClient(config, fetchImpl)
      .createIssue(issue)
      .catch((e) => e);
    expect(err.retryable).toBe(true);
    expect(err.message + err.stack).not.toContain(TOKEN);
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
  });
});
