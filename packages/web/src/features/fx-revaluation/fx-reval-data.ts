/**
 * M8-FX slice 4 engine calls: gain/loss reports and revaluations (`/api/ob/fx/*`). Engine only: sample sessions
 * keep multi-currency off and the screens say so. Every revaluation change invalidates `['fx']` (reports, history
 * and the rest of the multi-currency cache).
 */
import { queryOptions } from '@tanstack/react-query';
import { request } from '@/data/engine/http';
import { isSampleData } from '@/data/source';
import {
  mapRealized,
  mapRevaluation,
  mapRevaluationList,
  mapUnrealized,
  realizedQuery,
  revaluationBody,
  unrealizedQuery,
  type RateEntry,
  type RawRealized,
  type RawRevaluation,
  type RawUnrealized,
  type RealizedReport,
  type Revaluation,
  type UnrealizedReport,
} from './fx-reval-model';

export async function fetchRealized(from: string, to: string): Promise<RealizedReport> {
  return mapRealized(
    await request<RawRealized>('GET', '/api/ob/fx/reports/realized-gain-loss', {
      query: realizedQuery(from, to),
    }),
  );
}

export async function fetchUnrealized(
  asOf: string,
  rates: readonly RateEntry[] = [],
): Promise<UnrealizedReport> {
  return mapUnrealized(
    await request<RawUnrealized>('GET', '/api/ob/fx/reports/unrealized-gain-loss', {
      query: unrealizedQuery(asOf, rates),
    }),
  );
}

export async function fetchRevaluations(): Promise<Revaluation[]> {
  // Voided runs are included by default (newest first): the history shows them as Voided.
  return mapRevaluationList(await request<unknown>('GET', '/api/ob/fx/revaluations'));
}

/** Posts a revaluation for `date` at `rates` (re-running a date voids the earlier run, in the engine). */
export async function createRevaluation(date: string, rates: readonly RateEntry[]): Promise<Revaluation> {
  return mapRevaluation(
    await request<RawRevaluation>('POST', '/api/ob/fx/revaluations', { body: revaluationBody(date, rates) }),
  );
}

export async function voidRevaluation(id: string): Promise<Revaluation> {
  return mapRevaluation(
    await request<RawRevaluation>('POST', '/api/ob/fx/revaluations/{id}/void', { path: { id } }),
  );
}

export const fxRevalQ = {
  realized: (from: string, to: string) =>
    queryOptions({
      queryKey: ['fx', 'realized', from, to],
      queryFn: () => fetchRealized(from, to),
      enabled: !isSampleData() && Boolean(from && to) && from <= to,
      retry: false,
    }),
  unrealized: (asOf: string) =>
    queryOptions({
      queryKey: ['fx', 'unrealized', asOf],
      queryFn: () => fetchUnrealized(asOf),
      enabled: !isSampleData() && Boolean(asOf),
      retry: false,
    }),
  revaluations: () =>
    queryOptions({
      queryKey: ['fx', 'revaluations'],
      queryFn: fetchRevaluations,
      enabled: !isSampleData(),
      retry: false,
    }),
};
