import { FEEDBACK_LIMITS, FeedbackKind } from './Feedback.constants';

export interface FeedbackConfig {
  token: string;
  repo: string;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** `owner/name`, strictly. Returns null for anything else. */
export function parseRepo(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parts = value.trim().split('/');
  if (parts.length !== 2) return null;
  const [owner, name] = parts;
  if (!OWNER.test(owner) || !NAME.test(name)) return null;
  if (name === '.' || name === '..' || name.endsWith('.git')) return null;
  return `${owner}/${name}`;
}

/** The feature is on only when both values are set and valid. */
export function readFeedbackConfig(
  env: Record<string, string | undefined>,
): FeedbackConfig | null {
  const token = (env.FEEDBACK_GITHUB_TOKEN ?? '').trim();
  const repo = parseRepo(env.FEEDBACK_GITHUB_REPO);
  if (!token || !repo) return null;

  if (/[\s\u0000-\u001f\u007f]/.test(token) || token.length > 255) return null;
  return { token, repo };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SEGMENT = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * Route only: no host, query string or hash, and any segment that looks like a
 * record id (numbers, uuids, hex, mixed letters and digits) becomes `:id`.
 */
export function scrubPagePath(input: unknown): string {
  if (typeof input !== 'string') return '/';
  let path = input.trim().slice(0, 2000);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return '/';
    }
  }
  path = path.split('#')[0].split('?')[0];
  if (!path.startsWith('/')) return '/';
  const segments = path
    .split('/')
    .filter((s) => s.length > 0)
    .slice(0, 8)
    .map((segment) => {
      if (UUID.test(segment) || /^\d+$/.test(segment)) return ':id';
      if (!SAFE_SEGMENT.test(segment) || segment.length > 40) return ':id';
      // Short document numbers such as INV-001 or bill2: no route name has a digit.
      if (/\d/.test(segment)) return ':id';
      if (/^[0-9a-f]{8,}$/i.test(segment)) return ':id';
      return segment;
    });
  return `/${segments.join('/')}`.slice(0, FEEDBACK_LIMITS.pageMax);
}

/** A plain version label, or "unknown". */
export function cleanVersion(input: unknown): string {
  if (typeof input !== 'string') return 'unknown';
  const v = input.trim();
  return /^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/.test(v) ? v : 'unknown';
}

const LONE_SURROGATE =
  /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** At most `max` code points, never cutting a surrogate pair in half. */
export function truncateChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join('');
}

/** Normalises line endings and drops control characters (except newline/tab). */
export function cleanMessage(input: unknown): string {
  if (typeof input !== 'string') return '';
  const cleaned = input
    .replace(/\r\n?/g, '\n')
    .replace(
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,
      '',
    )
    .replace(LONE_SURROGATE, '\uFFFD');
  return truncateChars(cleaned, FEEDBACK_LIMITS.messageMax).trim();
}

/**
 * The system database connection is utf8 (3 bytes per character), so a
 * character outside the Basic Multilingual Plane (an emoji) would fail the
 * insert. Such characters are stored as `\u{1f600}`; a backslash that could be
 * mistaken for the start of an escape is doubled. `decodeStored` reverses it
 * exactly.
 */
export function encodeForStorage(text: string): string {
  return text
    .replace(/\\(?=\\|u\{|[\ud800-\udbff])/g, '\\\\')
    .replace(
      /[\ud800-\udbff][\udc00-\udfff]/g,
      (pair) => `\\u{${pair.codePointAt(0)!.toString(16)}}`,
    );
}

export function decodeStored(text: string): string {
  return text.replace(
    /\\(?:(\\)|u\{([0-9a-f]{1,6})\})/g,
    (_m, slash: string | undefined, hex: string | undefined) =>
      slash ? '\\' : String.fromCodePoint(parseInt(hex!, 16)),
  );
}

const KIND_LABEL: Record<FeedbackKind, string> = {
  problem: 'Problem',
  idea: 'Idea',
};

/**
 * Title from the first line: plain text only, so no mentions, references or
 * markup; bounded.
 */
export function buildTitle(kind: FeedbackKind, message: string): string {
  const firstLine =
    message.split('\n').find((line) => line.trim().length > 0) ?? '';
  let text = firstLine
    .replace(/[@#<>`[\]()!*_~|\\]/g, ' ')
    .replace(/\b[0-9a-f]{7,40}\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const prefix = `[${KIND_LABEL[kind]}] `;
  const room = FEEDBACK_LIMITS.titleMax - prefix.length;
  if (Array.from(text).length > room) {
    text = `${truncateChars(text, room - 1).trimEnd()}…`;
  }
  return `${prefix}${text || 'Feedback'}`;
}

/**
 * The user's text goes in a fenced block, which GitHub renders literally: no
 * mentions, issue or commit links, HTML or images. The fence is longer than
 * any run of backticks in the text, so the text cannot close it.
 */
export function fenceText(message: string): string {
  const longest = Math.max(
    0,
    ...(message.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${message}\n${fence}`;
}

export interface IssueInput {
  /** Random opaque reference, so a duplicate issue can be recognised. */
  reference?: string | null;
  kind: FeedbackKind;
  message: string;
  page: string;
  appVersion: string;
}

export function buildIssue(input: IssueInput): {
  title: string;
  body: string;
  labels: string[];
} {
  const body = [
    `**Type:** ${KIND_LABEL[input.kind]}`,
    `**Page:** \`${scrubPagePath(input.page)}\``,
    `**App version:** \`${cleanVersion(input.appVersion)}\``,
    '',
    '**Message**',
    '',
    fenceText(cleanMessage(input.message)),
    '',
    '_Sent from the in-app beta feedback button._',
    ...(input.reference && /^[0-9a-f]{16,32}$/.test(input.reference)
      ? [`_Reference: ${input.reference}_`]
      : []),
  ].join('\n');
  return {
    title: buildTitle(input.kind, cleanMessage(input.message)),
    body,
    labels: [input.kind],
  };
}
