/**
 * Evenbooks M3: tie-out runs. Parses an uploaded QuickBooks Online report export, runs the matching Evenbooks
 * report, compares to the cent and saves the run. The Evenbooks side is recomputed on every read.
 * See docs/evenbooks/design/m3-tie-out.md.
 */
import { AppNameService } from '@/modules/ob/AppName/AppName.service';
import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ExternalIdsService } from '../Integrations/ExternalIds.service';
import { migrationSource, withFullNames } from '../Migration/QboImport.service';
import { OPENING_JOURNAL_EXTERNAL_ID } from '../Migration/OpeningBalances.service';
import { parseConversionDate } from '../Migration/qbo/QboValues';
import { parseReport } from './parse/ReportParser';
import { compareReport } from './compare/Comparer';
import { TieOutReportsService } from './TieOutReports.service';
import {
  EngineAccount,
  EngineContact,
  ParsedReport,
  TieOutBasis,
  TieOutReport,
  TieOutResult,
  isAgingReport,
  isAsOfReport,
  isTieOutReport,
} from './TieOut.types';

export const MAX_STORED_LINES = 50_000;
const PAGE_SIZE = 50;

export interface CreateRunInput {
  report: string;
  buffer: Buffer;
  fileName?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  asOf?: string | null;
  basis?: string | null;
  source?: string | null;
  acceptDates?: boolean;
}

export interface MappingInput {
  lines: Array<{
    qbo_key: string;
    account_id?: number | null;
    contact_id?: number | null;
  }>;
  save_as_external_id?: boolean;
}

interface RunRow {
  id: number;
  report: TieOutReport;
  fromDate: string | null;
  toDate: string;
  basis: TieOutBasis;
  source: string;
  fileName: string | null;
  qboLines: ParsedReport;
  manualMappings: Record<string, number | null>;
  resultSummary: any;
  ties: boolean;
  createdBy: number | null;
  createdAt: string;
}

const busy = new Set<string>();

const json = <T>(value: unknown, fallback: T): T => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
};

const dateOnly = (value: unknown): string | null => {
  if (!value) return null;
  if (value instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())}`;
  }
  return String(value).slice(0, 10);
};

/** Keeps a file name printable and short; it is shown back to the user only as text. */
export const sanitiseFileName = (name: unknown): string | null => {
  if (typeof name !== 'string') return null;
  const clean = name
    .replace(/^.*[\\/]/, '')
    .replace(/[^\w .()\-]/g, '_')
    .slice(0, 255)
    .trim();
  return clean || null;
};

const err = (
  code: string,
  message: string,
  payload?: unknown,
  status?: HttpStatus,
) => new ServiceError(code, message, payload ?? null, status);

/**
 * A hand-mapping target: undefined clears the mapping, null maps to "no record", otherwise a positive
 * integer id. Anything else ("abc", 1.5, -2) is a 400 instead of a NaN reaching the database.
 */
export const mappingTarget = (
  value: unknown,
  field: string,
): number | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const n =
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw err(
      'TIEOUT_MAPPING_TARGET_INVALID',
      `${field} must be a positive whole number.`,
      { field, value },
      HttpStatus.BAD_REQUEST,
    );
  }
  return n;
};

const userDate = (value: unknown, field: string): string | null => {
  if (value === undefined || value === null || value === '') return null;
  const d = parseConversionDate(String(value));
  if (!d)
    throw err('TIEOUT_DATE_INVALID', `${field} must be a date (YYYY-MM-DD).`);
  return d;
};

@Injectable()
export class TieOutService {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly reports: TieOutReportsService,
    private readonly externalIds: ExternalIdsService,
    @Optional() private readonly cls?: ClsService,
    @Optional() private readonly appNames?: AppNameService,
  ) {}

  private db() {
    return this.tenantKnex();
  }

  private async safeRows<T>(query: () => Promise<T[]>): Promise<T[]> {
    try {
      return await query();
    } catch {
      return [];
    }
  }

  /** The M2 conversion date: the date of the opening-balance journal, when one was posted. */
  async conversionDate(): Promise<string | null> {
    const rows = await this.safeRows<any>(() =>
      this.db()('obExternalIds')
        .where({
          entityType: 'manual_journal',
          externalId: OPENING_JOURNAL_EXTERNAL_ID,
        })
        .where('source', 'like', 'qbo%')
        .whereNotNull('entityId')
        .select('entityId'),
    );
    if (!rows.length) return null;
    const journal = await this.db()('manualJournals')
      .whereIn(
        'id',
        rows.map((r) => r.entityId),
      )
      .orderBy('date', 'desc')
      .first('date');
    return dateOnly(journal?.date);
  }

  async context() {
    return { conversion_date: await this.conversionDate() };
  }

  private async loadAccounts(): Promise<EngineAccount[]> {
    const rows = await this.db()('accounts').select(
      'id',
      'name',
      'slug',
      'code',
      'parentAccountId',
    );
    return withFullNames(rows as any[], (r) => r.parentAccountId).map((r) => ({
      id: r.id,
      name: r.name,
      fullName: r.fullName,
      code: r.code ?? null,
      slug: r.slug ?? null,
    }));
  }

  private async loadContacts(report: TieOutReport): Promise<EngineContact[]> {
    const service = report === 'ar-aging' ? 'customer' : 'vendor';
    const rows = await this.db()('contacts')
      .where({ contactService: service })
      .select('id', 'displayName');
    return rows.map((r: any) => ({
      id: r.id,
      name: String(r.displayName ?? ''),
    }));
  }

  private async loadLinks(report: TieOutReport, source: string) {
    const entityType =
      report === 'ar-aging'
        ? 'customer'
        : report === 'ap-aging'
          ? 'vendor'
          : 'account';
    const rows = await this.safeRows<any>(() =>
      this.db()('obExternalIds')
        .where({ entityType, source })
        .whereNotNull('entityId')
        .select('externalId', 'entityId'),
    );
    return new Map<string, number>(
      rows.map((r) => [String(r.externalId).toLowerCase(), Number(r.entityId)]),
    );
  }

  /** Runs the Evenbooks report for the run's dates and compares it with the stored QuickBooks lines. */
  private async compute(
    parsed: ParsedReport,
    run: {
      report: TieOutReport;
      fromDate: string | null;
      toDate: string;
      basis: TieOutBasis;
      source: string;
    },
    manual: Record<string, number | null>,
    warnings: string[] = [],
  ): Promise<TieOutResult> {
    const [engine, accounts, contacts, links, conversion] = await Promise.all([
      this.reports.run(run),
      isAgingReport(run.report) ? Promise.resolve([]) : this.loadAccounts(),
      isAgingReport(run.report)
        ? this.loadContacts(run.report)
        : Promise.resolve([]),
      this.loadLinks(run.report, run.source),
      this.conversionDate(),
    ]);
    const appName = (await this.appNames?.get()) ?? 'Evenbooks';
    const notes = [...warnings];
    if (
      run.report === 'profit-loss' &&
      conversion &&
      run.fromDate &&
      run.fromDate <= conversion
    ) {
      notes.push(
        `This period starts on or before the conversion date (${conversion}). Opening balances carry balance-sheet amounts only, so income and expenses before that date are not in ${appName}.`,
      );
    }
    const result = compareReport({
      appName,
      parsed: { ...parsed, report: run.report },
      engine,
      accounts,
      contacts,
      links,
      manual,
      warnings: notes,
    });
    return {
      ...result,
      from_date: run.fromDate,
      to_date: run.toDate,
      basis: run.basis,
    };
  }

  private summary(result: TieOutResult) {
    return { ties: result.ties, counts: result.counts, totals: result.totals };
  }

  async createRun(input: CreateRunInput) {
    if (!isTieOutReport(input.report)) {
      throw err(
        'TIEOUT_REPORT_UNKNOWN',
        'report must be one of trial-balance, profit-loss, balance-sheet, ar-aging, ap-aging.',
      );
    }
    const report = input.report;
    const source = migrationSource(input.source);
    const parsed = parseReport(report, input.buffer);
    if (parsed.lines.length > MAX_STORED_LINES) {
      throw err(
        'TIEOUT_FILE_TOO_LARGE',
        `The report has more than ${MAX_STORED_LINES} lines.`,
      );
    }

    // Dates: what the user chose, else what the file says. A disagreement needs confirmation.
    const chosenTo =
      userDate(input.asOf, 'as_of') ?? userDate(input.toDate, 'to_date');
    const chosenFrom = isAsOfReport(report)
      ? null
      : userDate(input.fromDate, 'from_date');
    const toDate = chosenTo ?? parsed.toDate;
    const fromDate = isAsOfReport(report)
      ? null
      : (chosenFrom ?? parsed.fromDate);
    if (!toDate || (!isAsOfReport(report) && !fromDate)) {
      throw err(
        'TIEOUT_DATES_REQUIRED',
        'The file has no date line we could read; enter the report dates.',
      );
    }
    if (fromDate && fromDate > toDate) {
      throw err(
        'TIEOUT_DATE_INVALID',
        'from_date must be on or before to_date.',
      );
    }
    const warnings: string[] = [];
    const fileDates = { from_date: parsed.fromDate, to_date: parsed.toDate };
    const differs =
      (parsed.toDate && parsed.toDate !== toDate) ||
      (!isAsOfReport(report) &&
        parsed.fromDate &&
        parsed.fromDate !== fromDate);
    if (differs) {
      if (!input.acceptDates) {
        throw err(
          'TIEOUT_DATES_MISMATCH',
          `The file is dated ${parsed.dateLine}, which is not the period you picked. Confirm to compare anyway.`,
          { file: fileDates, chosen: { from_date: fromDate, to_date: toDate } },
        );
      }
      warnings.push(
        `The file is dated ${parsed.dateLine}; it was compared for the period you picked.`,
      );
    }
    let basis: TieOutBasis = parsed.basis;
    if (input.basis === 'cash' || input.basis === 'accrual') {
      if (input.basis !== parsed.basis) {
        warnings.push(
          `The file says ${parsed.basis} basis; ${(await this.appNames?.get()) ?? 'Evenbooks'} was run on ${input.basis} basis as you picked.`,
        );
      }
      basis = input.basis;
    } else if (input.basis) {
      throw err('TIEOUT_BASIS_INVALID', 'basis must be cash or accrual.');
    }

    const userId = (this.cls?.get('userId') as number | undefined) ?? null;
    const lockKey = `${this.cls?.get('organizationId') ?? ''}:${userId ?? ''}`;
    if (busy.has(lockKey)) {
      throw err(
        'TIEOUT_BUSY',
        'A tie-out run is already in progress.',
        null,
        HttpStatus.CONFLICT,
      );
    }
    busy.add(lockKey);
    try {
      const run = { report, fromDate, toDate, basis, source };
      const result = await this.compute(parsed, run, {}, warnings);
      const now = new Date();
      const [id] = await this.db()('obTieOutRuns').insert({
        report,
        fromDate,
        toDate,
        basis,
        source,
        fileName: sanitiseFileName(input.fileName),
        fileSha256: createHash('sha256').update(input.buffer).digest('hex'),
        qboLines: JSON.stringify({ ...parsed, warnings }),
        manualMappings: JSON.stringify({}),
        resultSummary: JSON.stringify(this.summary(result)),
        ties: result.ties,
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      });
      return this.present(
        Number(id),
        parsed,
        sanitiseFileName(input.fileName),
        result,
        this.summary(result),
        now.toISOString(),
      );
    } finally {
      busy.delete(lockKey);
    }
  }

  private present(
    id: number,
    parsed: ParsedReport,
    fileName: string | null,
    result: TieOutResult,
    atRunTime: any,
    createdAt: string,
  ) {
    return {
      id,
      file_name: fileName,
      created_at: createdAt,
      file: {
        company: parsed.company,
        title: parsed.title,
        date_line: parsed.dateLine,
        from_date: parsed.fromDate,
        to_date: parsed.toDate,
        basis: parsed.basis,
      },
      ...result,
      at_run_time: atRunTime,
    };
  }

  private async findRow(id: number): Promise<RunRow> {
    const row: any = await this.db()('obTieOutRuns').where({ id }).first();
    if (!row) {
      throw err(
        'TIEOUT_RUN_NOT_FOUND',
        'Tie-out run not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    return {
      ...row,
      fromDate: dateOnly(row.fromDate),
      toDate: dateOnly(row.toDate) as string,
      ties: !!row.ties,
      qboLines: json<ParsedReport>(row.qboLines, null as any),
      manualMappings: json<Record<string, number | null>>(
        row.manualMappings,
        {},
      ),
      resultSummary: json<any>(row.resultSummary, null),
    };
  }

  async reportOf(id: number): Promise<TieOutReport> {
    return (await this.findRow(id)).report;
  }

  async getRun(id: number) {
    const row = await this.findRow(id);
    const stored: any = row.qboLines;
    const result = await this.compute(
      stored,
      row,
      row.manualMappings,
      stored?.warnings ?? [],
    );
    return this.present(
      row.id,
      stored,
      row.fileName,
      result,
      row.resultSummary,
      new Date(row.createdAt).toISOString(),
    );
  }

  async listRuns(reports: TieOutReport[], report?: string, page = 1) {
    const p = Math.max(1, Math.floor(Number(page) || 1));
    const wanted =
      report && isTieOutReport(report)
        ? [report].filter((r) => reports.includes(r))
        : reports;
    const query = () =>
      this.db()('obTieOutRuns').whereIn(
        'report',
        wanted.length ? wanted : ['-'],
      );
    const [{ count }] = (await query().count({ count: '*' })) as any;
    const rows = await query()
      .orderBy('id', 'desc')
      .limit(PAGE_SIZE)
      .offset((p - 1) * PAGE_SIZE)
      .select(
        'id',
        'report',
        'fromDate',
        'toDate',
        'basis',
        'source',
        'fileName',
        'ties',
        'resultSummary',
        'createdAt',
      );
    return {
      runs: rows.map((r: any) => ({
        id: r.id,
        report: r.report,
        from_date: dateOnly(r.fromDate),
        to_date: dateOnly(r.toDate),
        basis: r.basis,
        source: r.source,
        file_name: r.fileName,
        ties: !!r.ties,
        counts: json<any>(r.resultSummary, {})?.counts ?? null,
        created_at: new Date(r.createdAt).toISOString(),
      })),
      pagination: { page: p, page_size: PAGE_SIZE, total: Number(count) },
    };
  }

  async updateMappings(id: number, input: MappingInput) {
    const row = await this.findRow(id);
    const stored: any = row.qboLines;
    const byKey = new Map<string, any>(
      (stored?.lines ?? []).map((l: any) => [l.key, l]),
    );
    const manual = { ...row.manualMappings };
    const aging = isAgingReport(row.report);
    for (const l of input?.lines ?? []) {
      if (!byKey.has(l.qbo_key)) {
        throw err('TIEOUT_LINE_UNKNOWN', `No line ${l.qbo_key} in this run.`);
      }
      const target = mappingTarget(
        aging ? l.contact_id : l.account_id,
        aging ? 'contact_id' : 'account_id',
      );
      if (target === undefined) delete manual[l.qbo_key];
      else manual[l.qbo_key] = target;
    }
    // Validate the picked records exist.
    const ids = Object.values(manual).filter(
      (v): v is number => typeof v === 'number',
    );
    if (ids.length) {
      const found = aging
        ? await this.db()('contacts').whereIn('id', ids).select('id')
        : await this.db()('accounts').whereIn('id', ids).select('id');
      const ok = new Set(found.map((r: any) => r.id));
      const missing = ids.filter((i) => !ok.has(i));
      if (missing.length) {
        throw err(
          'TIEOUT_MAPPING_TARGET_NOT_FOUND',
          `Not found: ${missing.join(', ')}.`,
          { ids: missing },
        );
      }
    }
    const warnings = [...(stored?.warnings ?? [])];
    if (input?.save_as_external_id) {
      const entityType =
        row.report === 'ar-aging'
          ? 'customer'
          : row.report === 'ap-aging'
            ? 'vendor'
            : 'account';
      for (const l of input.lines ?? []) {
        const target = manual[l.qbo_key];
        if (typeof target !== 'number') continue;
        const line = byKey.get(l.qbo_key);
        // TB labels and aging paths are full names; P&L/BS headings mix sections with parents, so use the name.
        const externalId =
          row.report === 'profit-loss' || row.report === 'balance-sheet'
            ? line.name
            : (line.candidates?.[0] ?? line.label);
        try {
          await this.externalIds.setExternalId({
            entityType,
            entityId: target,
            source: row.source,
            externalId,
          });
        } catch (e: any) {
          warnings.push(
            `Could not save the mapping for "${line.label}": ${e?.message ?? e}`,
          );
        }
      }
    }
    const result = await this.compute(stored, row, manual, warnings);
    await this.db()('obTieOutRuns')
      .where({ id })
      .update({
        manualMappings: JSON.stringify(manual),
        resultSummary: JSON.stringify(this.summary(result)),
        ties: result.ties,
        updatedAt: new Date(),
      });
    return this.present(
      row.id,
      stored,
      row.fileName,
      result,
      this.summary(result),
      new Date(row.createdAt).toISOString(),
    );
  }

  async deleteRun(id: number) {
    await this.findRow(id);
    await this.db()('obTieOutRuns').where({ id }).delete();
    return { id, deleted: true };
  }
}
