/**
 * M2 opening balances against the engine (`/api/ob/migration/opening-balances[/dry-run]`,
 * design/m2-opening-balance-web.md). Bodies go out in snake_case decimals; answers come back in cents.
 *
 * The post calls `api.POST` itself (not `request()`) because a retry may carry the A1 closing-date override
 * headers, and an engine error carries the dry-run answer in `errors[0].payload`, which the wizard reuses.
 */
import { api } from '@/lib/api/client';
import { ApiError, parseApiError } from '@/lib/api/errors';
import { camelize, centsToNumber, str, toCents } from '@/lib/api/normalize';
import type {
  ClosingOverride,
  ExistingOpeningJournal,
  OpeningBalancesInput,
  OpeningBalancesSource,
  OpeningPostResult,
  OpeningPreview,
} from '@/features/opening-balances/types';
import { request, type EnginePath } from './http';
import { getClosingDate } from './year-end';

const DRY_RUN: EnginePath = '/api/ob/migration/opening-balances/dry-run';
const POST: EnginePath = '/api/ob/migration/opening-balances';

interface RawPreview {
  conversionDate: string;
  journalId: number | string | null;
  tbMode: boolean;
  lines?: { accountId: number | string; accountName?: string | null; debit?: number; credit?: number }[];
  totalDebit?: number;
  totalCredit?: number;
  openingBalanceEquity?: number;
  expectedOpeningBalanceEquityBalance?: number;
  skipped?: {
    accountId: number | string;
    accountName?: string | null;
    provided?: number;
    imported?: number;
  }[];
  conflicts?: { count?: number; earliestDate?: string | null; types?: string[] };
  errors?: { code: string; message: string; line?: number | null }[];
  warnings?: string[];
}

interface RawPost extends RawPreview {
  created?: boolean;
  previousJournalId?: number | string | null;
}

const idOrNull = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));

export function mapPreview(r: RawPreview): OpeningPreview {
  return {
    conversionDate: String(r.conversionDate ?? '').slice(0, 10),
    journalId: idOrNull(r.journalId),
    tbMode: Boolean(r.tbMode),
    lines: (r.lines ?? []).map((l) => ({
      accountId: String(l.accountId),
      accountName: str(l.accountName) ?? '',
      debit: toCents(l.debit),
      credit: toCents(l.credit),
    })),
    totalDebit: toCents(r.totalDebit),
    totalCredit: toCents(r.totalCredit),
    openingBalanceEquity: toCents(r.openingBalanceEquity),
    expectedObeBalance: toCents(r.expectedOpeningBalanceEquityBalance),
    skipped: (r.skipped ?? []).map((s) => ({
      accountId: String(s.accountId),
      accountName: str(s.accountName) ?? '',
      provided: toCents(s.provided),
      imported: toCents(s.imported),
    })),
    conflicts: {
      count: Number(r.conflicts?.count ?? 0),
      earliestDate: r.conflicts?.earliestDate ? String(r.conflicts.earliestDate).slice(0, 10) : null,
      types: r.conflicts?.types ?? [],
    },
    errors: (r.errors ?? []).map((e) => ({
      code: e.code,
      message: e.message,
      line: typeof e.line === 'number' ? e.line : null,
    })),
    warnings: r.warnings ?? [],
  };
}

export function openingBody(input: OpeningBalancesInput): Record<string, unknown> {
  return {
    conversion_date: input.conversionDate,
    lines: input.lines.map((l) => ({
      account_id: Number(l.accountId),
      debit: centsToNumber(l.debit),
      credit: centsToNumber(l.credit),
    })),
    ...(input.force ? { force: true } : {}),
  };
}

/** An engine refusal: the first error code, plus the dry-run answer when the engine attached one. */
export class OpeningBalancesError extends ApiError {
  constructor(
    base: ApiError,
    public readonly code: string,
    public readonly preview: OpeningPreview | null,
  ) {
    super(base.message, base.status, base.codes, base.fieldErrors);
    this.name = 'OpeningBalancesError';
  }
}

function toError(status: number, body: unknown): OpeningBalancesError {
  const base = parseApiError(status, body);
  const first = (body as { errors?: { type?: string; payload?: unknown }[] } | undefined)?.errors?.[0];
  const payload = first?.payload;
  const preview =
    payload && typeof payload === 'object' && 'conversionDate' in camelize<object>(payload)
      ? mapPreview(camelize<RawPreview>(payload))
      : null;
  return new OpeningBalancesError(base, first?.type ?? '', preview);
}

type UntypedPost = (
  url: string,
  init: { body: unknown; headers?: Record<string, string> },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>;

async function postJson(url: EnginePath, body: unknown, headers: Record<string, string> = {}) {
  const call = (api as unknown as { POST: UntypedPost }).POST;
  const { data, error, response } = await call(url, { body, headers });
  if (!response.ok) throw toError(response.status, error);
  return camelize<RawPost>(data);
}

interface RawJournal {
  id: number | string;
  date: string;
  entries?: { index?: number; accountId: number | string; debit?: number | null; credit?: number | null }[];
}

export const openingBalancesEngine: OpeningBalancesSource = {
  async dryRun(input) {
    return mapPreview(await postJson(DRY_RUN, openingBody(input)));
  },

  async post(input, override: ClosingOverride = {}): Promise<OpeningPostResult> {
    const headers: Record<string, string> = {};
    if (override.acknowledge) headers['x-closing-date-acknowledge'] = 'true';
    if (override.password) headers['x-closing-date-password'] = override.password;
    const raw = await postJson(POST, openingBody(input), headers);
    return {
      ...mapPreview(raw),
      journalId: String(raw.journalId),
      created: Boolean(raw.created),
      previousJournalId: idOrNull(raw.previousJournalId),
    };
  },

  closingDate: getClosingDate,

  async journal(id): Promise<ExistingOpeningJournal> {
    const raw = await request<RawJournal>('GET', '/api/manual-journals/{id}', { path: { id } });
    const entries = [...(raw.entries ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return {
      id: String(raw.id),
      date: String(raw.date).slice(0, 10),
      lines: entries.map((e) => ({
        accountId: String(e.accountId),
        debit: toCents(e.debit ?? 0),
        credit: toCents(e.credit ?? 0),
      })),
    };
  },
};
