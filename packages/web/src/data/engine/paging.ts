import { LIST_LIMIT } from '../types';
import { request, type EnginePath } from './http';

/** Most pages `allPages` reads (1,000 rows each, so 50,000 rows) before it stops. */
export const MAX_LIST_PAGES = 50;

export interface AllPages<T> {
  rows: T[];
  /** False when the list had more than `maxPages` pages: `rows` then holds only the first ones. */
  complete: boolean;
}

/**
 * Every row of an engine list, page by page (`LIST_LIMIT` rows a page). It stops when the rows read reach the
 * `pagination.total` the engine reports, or on an empty page. A short page does not end it: the engine may send
 * fewer rows than asked for and still have more. Rows are read from `rowsKey` (else `data`).
 */
export async function allPages<T>(
  path: EnginePath,
  query: Record<string, string | number | boolean | undefined> = {},
  { maxPages = MAX_LIST_PAGES, rowsKey = 'data' }: { maxPages?: number; rowsKey?: string } = {},
): Promise<AllPages<T>> {
  const rows: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await request<Record<string, unknown> & { pagination?: { total?: unknown } }>('GET', path, {
      query: { ...query, page, page_size: LIST_LIMIT },
    });
    const list = res[rowsKey] ?? res.data;
    const got = Array.isArray(list) ? (list as T[]) : [];
    rows.push(...got);
    const raw = res.pagination?.total;
    const total = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
    if (!got.length || (Number.isFinite(total) && rows.length >= total)) return { rows, complete: true };
  }
  return { rows, complete: false };
}

/**
 * Every customer or vendor. Sorted by name: the engine's default (creation time) is one value for a whole
 * import, so rows could repeat or go missing between pages.
 */
export async function allContacts<T>(
  path: '/api/customers' | '/api/vendors',
  inactive = false,
): Promise<T[]> {
  const { rows } = await allPages<T>(path, {
    column_sort_by: 'display_name',
    sort_order: 'asc',
    ...(inactive ? { inactive_mode: true } : {}),
  });
  return rows;
}
