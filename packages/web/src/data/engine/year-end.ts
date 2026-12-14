/** Fiscal year (B4, `/api/ob/fiscal-year`) and Close the books (A1, `/api/closing-date`). */
import { ApiError } from '@/lib/api/errors';
import { fiscalYearContaining, previousFiscalYear } from '@/lib/fiscal-year';
import { todayIso } from '@/lib/dates';
import type { ClosingDateInput, ClosingDateSettings, FiscalYearSettings } from '../types';
import { request } from './http';

interface RawFiscalYear {
  startMonth: number;
  thisFiscalYear: { from: string; to: string };
  lastFiscalYear: { from: string; to: string };
}

interface RawClosingDate {
  closingDate: string | null;
  mode: 'warn' | 'password' | null;
  hasPassword: boolean;
}

function localFiscalYear(startMonth: number, editable: boolean): FiscalYearSettings {
  const today = todayIso();
  return {
    startMonth,
    thisFiscalYear: fiscalYearContaining(today, startMonth),
    lastFiscalYear: previousFiscalYear(today, startMonth),
    editable,
  };
}

export async function getFiscalYear(): Promise<FiscalYearSettings> {
  try {
    const r = await request<{ data: RawFiscalYear }>('GET', '/api/ob/fiscal-year', {
      query: { date: todayIso() },
    });
    return {
      startMonth: r.data.startMonth,
      thisFiscalYear: r.data.thisFiscalYear,
      lastFiscalYear: r.data.lastFiscalYear,
      editable: true,
    };
  } catch (err) {
    // An engine without B4: calendar-year periods, nothing to edit.
    if (err instanceof ApiError && err.status === 404) return localFiscalYear(1, false);
    throw err;
  }
}

export async function saveFiscalYearStartMonth(startMonth: number): Promise<FiscalYearSettings> {
  await request('PUT', '/api/ob/fiscal-year', { body: { startMonth } });
  return getFiscalYear();
}

function mapClosingDate(raw: RawClosingDate): ClosingDateSettings {
  return {
    closingDate: raw.closingDate ?? null,
    mode: raw.mode === 'password' ? 'password' : 'warn',
    hasPassword: Boolean(raw.hasPassword),
  };
}

export async function getClosingDate(): Promise<ClosingDateSettings> {
  const r = await request<{ data: RawClosingDate }>('GET', '/api/closing-date');
  return mapClosingDate(r.data);
}

export async function saveClosingDate(input: ClosingDateInput): Promise<ClosingDateSettings> {
  const body: Record<string, string> = { closingDate: input.closingDate, mode: input.mode };
  if (input.mode === 'password' && input.password) body.password = input.password;
  const r = await request<{ data: RawClosingDate }>('PUT', '/api/closing-date', { body });
  return mapClosingDate(r.data);
}

export async function clearClosingDate(): Promise<ClosingDateSettings> {
  const r = await request<{ data: RawClosingDate }>('DELETE', '/api/closing-date');
  return mapClosingDate(r.data);
}
