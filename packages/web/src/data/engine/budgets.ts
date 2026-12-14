/**
 * M7.4c budgets on the engine (`/api/ob/budgets*`, guarded by the Budget ability and the BUDGETING feature).
 * Request bodies are snake_case (the contract); responses are camelised by `request()`. Money: decimals on the
 * wire, integer cents in the domain (`toCents` / `centsToNumber`).
 *
 * The two budget reports (`/api/ob/reports/budget-overview|budget-vs-actuals`) are planned in `reports.ts`.
 */
import { centsToNumber, toCents } from '@/lib/api/normalize';
import type {
  Budget,
  BudgetCellChange,
  BudgetGrid,
  BudgetInput,
  BudgetInterval,
  BudgetSection,
  BudgetSubdivideBy,
  BudgetUpdate,
} from '../types';
import { request } from './http';

interface BudgetRaw {
  id: number | string;
  name: string;
  fiscalYear: number | string;
  interval: BudgetInterval;
  subdivideBy: BudgetSubdivideBy;
  fromDate: string;
  toDate: string;
  hasLines?: boolean | number;
  createdAt?: string | null;
}

interface GridRaw {
  budget: BudgetRaw;
  subdivisionId: number | string | null;
  subdivisions?: { id: number | string; name: string }[];
  periods: { key: string; label: string; months: string[] }[];
  accounts: {
    id: number | string;
    name: string;
    code?: string | null;
    accountType: string;
    section: BudgetSection;
    parentAccountId?: number | string | null;
    cells?: Record<string, number | string>;
    total?: number | string;
  }[];
}

const day = (s: string) => String(s ?? '').slice(0, 10);

export function mapBudget(r: BudgetRaw): Budget {
  return {
    id: String(r.id),
    name: r.name,
    fiscalYear: Number(r.fiscalYear),
    interval: r.interval,
    subdivideBy: r.subdivideBy ?? 'none',
    fromDate: day(r.fromDate),
    toDate: day(r.toDate),
    hasLines: r.hasLines === true || r.hasLines === 1,
    createdAt: r.createdAt ?? null,
  };
}

export function mapGrid(r: GridRaw): BudgetGrid {
  return {
    budget: mapBudget(r.budget),
    subdivisionId: r.subdivisionId === null || r.subdivisionId === undefined ? null : String(r.subdivisionId),
    subdivisions: (r.subdivisions ?? []).map((s) => ({ id: String(s.id), name: s.name })),
    periods: r.periods.map((p) => ({ key: day(p.key), label: p.label, months: p.months.map(day) })),
    accounts: r.accounts.map((a) => ({
      id: String(a.id),
      name: a.name,
      code: a.code ?? null,
      accountType: a.accountType,
      section: a.section,
      parentAccountId:
        a.parentAccountId === null || a.parentAccountId === undefined ? null : String(a.parentAccountId),
      // Period keys are dates (no underscores), so camelising left them as sent.
      cells: Object.fromEntries(Object.entries(a.cells ?? {}).map(([k, v]) => [day(k), toCents(v)])),
      total: toCents(a.total),
    })),
  };
}

export async function listBudgets(): Promise<Budget[]> {
  const raw = await request<{ budgets: BudgetRaw[] }>('GET', '/api/ob/budgets');
  return (raw.budgets ?? []).map(mapBudget);
}

export async function getBudget(id: string): Promise<Budget> {
  const raw = await request<{ budget: BudgetRaw }>('GET', '/api/ob/budgets/{id}', { path: { id } });
  return mapBudget(raw.budget);
}

export async function createBudget(input: BudgetInput): Promise<Budget> {
  const raw = await request<{ budget: BudgetRaw; unassignedTotal?: number | string }>(
    'POST',
    '/api/ob/budgets',
    {
      body: {
        name: input.name,
        fiscal_year: input.fiscalYear,
        interval: input.interval,
        subdivide_by: input.subdivideBy,
        prefill_year: input.prefillYear,
        ...(input.basis ? { basis: input.basis } : {}),
      },
    },
  );
  const unassigned = toCents(raw.unassignedTotal ?? 0);
  return { ...mapBudget(raw.budget), ...(unassigned ? { prefillUnassigned: unassigned } : {}) };
}

export async function updateBudget(id: string, patch: BudgetUpdate): Promise<Budget> {
  const body: Record<string, unknown> = {};
  if (patch.name !== undefined) body.name = patch.name;
  if (patch.interval !== undefined) body.interval = patch.interval;
  if (patch.subdivideBy !== undefined) body.subdivide_by = patch.subdivideBy;
  const raw = await request<{ budget: BudgetRaw }>('PUT', '/api/ob/budgets/{id}', { path: { id }, body });
  return mapBudget(raw.budget);
}

export async function deleteBudget(id: string): Promise<void> {
  await request<unknown>('DELETE', '/api/ob/budgets/{id}', { path: { id } });
}

export async function copyBudget(id: string, input: { name: string; fiscalYear?: number }): Promise<Budget> {
  const raw = await request<{ budget: BudgetRaw }>('POST', '/api/ob/budgets/{id}/copy', {
    path: { id },
    body: { name: input.name, ...(input.fiscalYear !== undefined ? { fiscal_year: input.fiscalYear } : {}) },
  });
  return mapBudget(raw.budget);
}

export async function getBudgetGrid(id: string, subdivisionId?: string | null): Promise<BudgetGrid> {
  const raw = await request<GridRaw>('GET', '/api/ob/budgets/{id}/grid', {
    path: { id },
    query: { subdivision_id: subdivisionId ?? undefined },
  });
  return mapGrid(raw);
}

export async function saveBudgetGrid(
  id: string,
  subdivisionId: string | null,
  cells: BudgetCellChange[],
): Promise<BudgetGrid> {
  // The engine takes at most 5,000 cells per call: larger saves go in chunks (each chunk is its own transaction).
  const chunks: BudgetCellChange[][] = [];
  for (let i = 0; i < cells.length; i += MAX_CELLS) chunks.push(cells.slice(i, i + MAX_CELLS));
  if (!chunks.length) chunks.push([]);
  let raw: GridRaw | undefined;
  for (const chunk of chunks) {
    raw = await request<GridRaw>('PUT', '/api/ob/budgets/{id}/grid', {
      path: { id },
      body: {
        subdivision_id: subdivisionId === null ? null : Number(subdivisionId),
        cells: chunk.map((c) => ({
          account_id: Number(c.accountId),
          period: c.period,
          amount: centsToNumber(c.amount),
        })),
      },
    });
  }
  return mapGrid(raw as GridRaw);
}

export const MAX_CELLS = 5000;
