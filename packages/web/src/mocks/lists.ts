/**
 * Sample-data classes and locations, audit log rows and export (M8 P9a) for demo sessions. In memory, invented
 * names. Mirrors the engine's rules: names are unique per dimension (inactive ones included), nothing is deleted.
 */
import type { ListsSource } from '@/data/lists/source';
import type { AuditLogRow, DimensionKind, DimensionRow } from '@/data/lists/types';
import { ApiError } from '@/lib/api/errors';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

const refuse = (code: string, message: string, status = 400) =>
  Promise.reject(new ApiError(message, status, [code], { name: message }));

const SEED: Record<DimensionKind, DimensionRow[]> = {
  class: [
    { id: 'c1', name: 'Consulting', active: true },
    { id: 'c2', name: 'Retail', active: true },
    { id: 'c3', name: 'Workshops', active: false },
  ],
  location: [
    { id: 'l1', name: 'Downtown', active: true },
    { id: 'l2', name: 'Harbor', active: true },
  ],
};

const AUDIT: AuditLogRow[] = [
  {
    id: 'a3',
    createdAt: '2026-12-10T15:42:00.000Z',
    userId: 1,
    userName: 'Alex Rivera',
    userEmail: 'alex@example.test',
    action: 'created',
    subject: 'SaleInvoice',
    subjectId: 1042,
    summary: 'Invoice INV-1042 created',
    metadata: { invoiceNumber: 'INV-1042' },
    ip: '203.0.113.7',
  },
  {
    id: 'a2',
    createdAt: '2026-12-09T11:05:00.000Z',
    userId: 1,
    userName: 'Alex Rivera',
    userEmail: 'alex@example.test',
    action: 'edited',
    subject: 'Customer',
    subjectId: 7,
    summary: 'Customer Maple Street Bakery edited',
    metadata: null,
    ip: '203.0.113.7',
  },
  {
    id: 'a1',
    createdAt: '2026-12-08T09:30:00.000Z',
    userId: 2,
    userName: 'Sam Okafor',
    userEmail: 'sam@example.test',
    action: 'created',
    subject: 'Expense',
    subjectId: 88,
    summary: 'Expense created',
    metadata: null,
    ip: '203.0.113.7',
  },
];

let options: Record<DimensionKind, DimensionRow[]> = structuredClone(SEED);
let seq = 100;

const norm = (s: string) => s.trim().toLowerCase();

export const mockLists: ListsSource = {
  dimensionOptions: (kind, includeInactive) =>
    latency(
      options[kind].filter((o) => includeInactive || o.active).sort((a, b) => a.name.localeCompare(b.name)),
    ),
  createDimensionOption: (kind, name) => {
    const trimmed = name.trim();
    if (!trimmed) return refuse('DIMENSION_OPTION_NAME_INVALID', 'Enter a name.');
    if (options[kind].some((o) => norm(o.name) === norm(trimmed)))
      return refuse(
        'DIMENSION_OPTION_NAME_EXISTS',
        'That name is already used, maybe by an inactive entry. Show inactive entries and make that one active instead.',
      );
    const row = { id: `${kind[0]}${++seq}`, name: trimmed, active: true };
    options[kind].push(row);
    return latency(row);
  },
  editDimensionOption: (kind, id, patch) => {
    const row = options[kind].find((o) => o.id === id);
    if (!row)
      return refuse('DIMENSION_OPTION_NOT_FOUND', 'That entry no longer exists. Refresh the list.', 404);
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) return refuse('DIMENSION_OPTION_NAME_INVALID', 'Enter a name.');
      if (options[kind].some((o) => o.id !== id && norm(o.name) === norm(trimmed)))
        return refuse(
          'DIMENSION_OPTION_NAME_EXISTS',
          'That name is already used, maybe by an inactive entry. Show inactive entries and make that one active instead.',
        );
      row.name = trimmed;
    }
    if (patch.active !== undefined) row.active = patch.active;
    return latency(row);
  },
  auditLogs: (query) => {
    const rows = AUDIT.filter(
      (r) =>
        (!query.subject || r.subject === query.subject) &&
        (!query.action || r.action === query.action) &&
        (!query.from || r.createdAt.slice(0, 10) >= query.from) &&
        (!query.to || r.createdAt.slice(0, 10) <= query.to),
    );
    const start = (query.page - 1) * query.pageSize;
    return latency({
      rows: rows.slice(start, start + query.pageSize),
      total: rows.length,
      page: query.page,
      pageSize: query.pageSize,
    });
  },
  auditFilterOptions: () =>
    latency({
      subjects: [
        { key: 'Customer', label: 'Customer' },
        { key: 'Expense', label: 'Expense' },
        { key: 'SaleInvoice', label: 'Invoice' },
      ],
      actions: [
        { key: 'created', label: 'Created' },
        { key: 'edited', label: 'Edited' },
      ],
    }),
  exportList: () =>
    Promise.reject(new ApiError('Exports read your company file; sample data has none.', 400)),
};

/** Test helper: reset in-memory state. */
export function resetMockLists(): void {
  options = structuredClone(SEED);
  seq = 100;
}
