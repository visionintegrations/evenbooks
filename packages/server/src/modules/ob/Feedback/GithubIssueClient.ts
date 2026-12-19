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
    /**
     * GitHub may already have created the issue (the request went out but the
     * outcome is unknown). Such a send is never retried blindly.
     */
    public readonly maybeAccepted = false,
    /** Server-suggested wait, already capped. */
    public readonly retryAfterMs?: number,
  ) {
    super(code);
    this.name = 'GithubIssueError';
  }
}

export const GITHUB_API_HOST = 'https://api.github.com';
export const GITHUB_TIMEOUT_MS = 10_000;
/** The longest Retry-After wait that is honoured. */
export const MAX_RETRY_AFTER_MS = 10 * 60 * 1000;

/** Errors that prove the request never reached GitHub. */
const NEVER_SENT = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
]);

function neverSent(error: unknown): boolean {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.cause?.code ?? e?.code;
  return typeof code === 'string' && NEVER_SENT.has(code);
}

/** Retry-After as seconds or an HTTP date, capped; undefined when unusable. */
export function parseRetryAfter(
  value: unknown,
  now = Date.now(),
): number | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const v = value.trim();
  let ms: number;
  if (/^\d{1,9}$/.test(v)) ms = Number(v) * 1000;
  else {
    const at = Date.parse(v);
    if (Number.isNaN(at)) return undefined;
    ms = at - now;
  }
  if (!(ms > 0)) return undefined;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

type FetchLike = (
  url: string,
  init: any,
) => Promise<{
  status: number;
  headers?: { get(name: string): string | null };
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
    } catch (error) {
      // Never keep the error: it could carry request details. Refused
      // connections and DNS failures prove nothing was sent; a timeout or a
      // reset may have come after GitHub accepted the request.
      if (neverSent(error)) throw new GithubIssueError('network', true);
      throw new GithubIssueError('network_unknown', false, true);
    }
    if (res.status === 201) {
      let number: unknown;
      try {
        number = (await res.json())?.number;
      } catch {
        number = undefined;
      }
      if (!Number.isInteger(number) || (number as number) < 1) {
        // GitHub answered 201: the issue exists, only its number is unknown.
        throw new GithubIssueError('bad_response', false, true);
      }
      return { number: number as number };
    }
    // 403 can be a secondary rate limit, so it is retried (a bad token keeps
    // failing and ends as "failed" after the last attempt).
    // A 5xx other than 503 can come from a proxy after GitHub created the
    // issue, so it is not retried: the row becomes "unknown". 503 means the
    // service was unavailable and is retried.
    const maybeAccepted = res.status >= 500 && res.status !== 503;
    const retryable =
      res.status === 429 || res.status === 403 || res.status === 503;
    let retryAfterMs: number | undefined;
    if (retryable) {
      try {
        retryAfterMs = parseRetryAfter(res.headers?.get('retry-after'));
      } catch {
        retryAfterMs = undefined;
      }
    }
    throw new GithubIssueError(
      `github_${res.status}`,
      retryable,
      maybeAccepted,
      retryAfterMs,
    );
  }
}
