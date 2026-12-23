/**
 * Engine journal entries (`/api/manual-journals`). Body follows `CommandManualJournalDto`: `journalNumber` is
 * always sent because the engine refuses a blank one even with auto-numbering on (design note, engine gaps).
 */
import { centsToNumber, str, toCents } from '@/lib/api/normalize';
import type { Dimensions, JournalDetail, JournalInput, JournalSummary } from '../types';
import { dimensions, tagsFrom, trackingFor, type RawTag } from './dimensions';
import { request } from './http';
import { allPages } from './paging';

interface RawJournalEntry {
  index?: number;
  accountId: number;
  debit?: number | null;
  credit?: number | null;
  note?: string | null;
  contactId?: number | null;
  trackingCategories?: RawTag[] | null;
}

export interface RawJournal {
  id: number;
  journalNumber?: string | null;
  date: string;
  description?: string | null;
  amount?: number | null;
  isPublished?: boolean | null;
  publishedAt?: string | null;
  entries?: RawJournalEntry[];
}

export function mapJournalSummary(r: RawJournal): JournalSummary {
  return {
    id: String(r.id),
    journalNo: str(r.journalNumber) ?? '',
    date: r.date.slice(0, 10),
    memo: str(r.description) ?? '',
    total: toCents(r.amount ?? (r.entries ?? []).reduce((s, e) => s + Number(e.debit ?? 0), 0)),
    // Only an explicit answer marks a draft.
    published: r.isPublished ?? r.publishedAt !== null,
  };
}

export function mapJournalDetail(r: RawJournal, dims: Dimensions): JournalDetail {
  const entries = [...(r.entries ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const tags = entries.map((e) => tagsFrom(dims, e.trackingCategories));
  return {
    ...mapJournalSummary(r),
    locationId: tags.find((t) => t.locationId)?.locationId ?? null,
    lines: entries.map((e, i) => ({
      accountId: String(e.accountId),
      debit: toCents(e.debit ?? 0),
      credit: toCents(e.credit ?? 0),
      description: str(e.note) ?? '',
      contactId: e.contactId ? String(e.contactId) : null,
      classId: tags[i]!.classId,
    })),
  };
}

/** Body for POST/PUT /api/manual-journals. `publish: true`: a saved QBO journal entry posts at once. */
export function journalBody(input: JournalInput, dims: Dimensions): Record<string, unknown> {
  return {
    date: input.date,
    journalNumber: input.journalNo.trim(),
    description: input.memo.trim(),
    publish: true,
    entries: input.lines.map((l, i) => {
      const trackingCategories = trackingFor(dims, l.classId, input.locationId);
      return {
        index: i + 1,
        accountId: Number(l.accountId),
        ...(l.debit ? { debit: centsToNumber(l.debit) } : {}),
        ...(l.credit ? { credit: centsToNumber(l.credit) } : {}),
        note: l.description.trim() || undefined,
        ...(l.contactId ? { contactId: Number(l.contactId) } : {}),
        ...(trackingCategories ? { trackingCategories } : {}),
      };
    }),
  };
}

/**
 * Every journal entry, newest first (an import can bring in more than one page). The pages are read by journal
 * no., which is unique: dates and creation times repeat, so rows could repeat or go missing between pages.
 */
export async function listJournals(): Promise<JournalSummary[]> {
  const { rows } = await allPages<RawJournal>('/api/manual-journals', {
    column_sort_by: 'journal_number',
    sort_order: 'asc',
  });
  return rows
    .map(mapJournalSummary)
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) || b.journalNo.localeCompare(a.journalNo, undefined, { numeric: true }),
    );
}

export async function getJournal(id: string): Promise<JournalDetail> {
  const [raw, dims] = await Promise.all([
    request<RawJournal>('GET', '/api/manual-journals/{id}', { path: { id } }),
    dimensions(),
  ]);
  return mapJournalDetail(raw, dims);
}

export async function saveJournal(
  id: string | null,
  input: JournalInput,
): Promise<{ id: string; journalNo: string }> {
  const body = journalBody(input, await dimensions());
  if (id) {
    // PUT answers `{ manualJournal, oldManualJournal }`.
    await request('PUT', '/api/manual-journals/{id}', { path: { id }, body });
    return { id, journalNo: input.journalNo.trim() };
  }
  const saved = await request<RawJournal>('POST', '/api/manual-journals', { body });
  return { id: String(saved.id), journalNo: str(saved.journalNumber) ?? input.journalNo.trim() };
}

/** QBO-style next number: the highest all-digit journal no. plus one ("1" for the first entry). */
export function nextNumberFrom(numbers: string[]): string {
  const max = numbers.reduce((m, n) => (/^\d+$/.test(n.trim()) ? Math.max(m, Number(n.trim())) : m), 0);
  return String(max + 1);
}

export async function nextJournalNumber(): Promise<string> {
  return nextNumberFrom((await listJournals()).map((j) => j.journalNo));
}
