import { FeedbackConfig } from './Feedback.rules';

export interface IssueClient {
  createIssue(issue: {
    title: string;
    body: string;
    labels: string[];
  }): Promise<{ number: number }>;
}

/**
 * A failed GitHub call. Only a status and whether a retry may help: never the
 * response, the request or the token.
 */
export class GithubIssueError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean,
  ) {
    super(code);
    this.name = 'GithubIssueError';
  }
}

export const GITHUB_API_HOST = 'https://api.github.com';
export const GITHUB_TIMEOUT_MS = 10_000;

type FetchLike = (
  url: string,
  init: any,
) => Promise<{
  status: number;
  json(): Promise<any>;
}>;

/**
 * The only code that talks to GitHub: fixed host, one POST to the issues
 * endpoint of the configured repo, a timeout, and no redirects followed.
 */
export class GithubIssueClient implements IssueClient {
  constructor(
    private readonly getConfig: () => FeedbackConfig | null,
    private readonly fetchImpl: FetchLike = (url, init) =>
      fetch(url, init) as any,
    private readonly timeoutMs = GITHUB_TIMEOUT_MS,
  ) {}

  async createIssue(issue: { title: string; body: string; labels: string[] }) {
    const config = this.getConfig();
    if (!config) throw new GithubIssueError('feedback_off', false);
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.fetchImpl(
        `${GITHUB_API_HOST}/repos/${config.repo}/issues`,
        {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(this.timeoutMs),
          headers: {
            Authorization: `Bearer ${config.token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'evenbooks-feedback',
          },
          body: JSON.stringify(issue),
        },
      );
    } catch {
      // Never keep the error: it could carry request details.
      throw new GithubIssueError('network', true);
    }
    if (res.status === 201) {
      let number: unknown;
      try {
        number = (await res.json())?.number;
      } catch {
        number = undefined;
      }
      if (!Number.isInteger(number) || (number as number) < 1) {
        throw new GithubIssueError('bad_response', false);
      }
      return { number: number as number };
    }
    const retryable = res.status === 429 || res.status >= 500;
    throw new GithubIssueError(`github_${res.status}`, retryable);
  }
}
