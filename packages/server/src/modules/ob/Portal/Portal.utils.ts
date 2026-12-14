/** Evenbooks M7b: pure rules of the customer portal. See docs/evenbooks/design/m7-portal-payments.md. */
import * as moment from 'moment';
import { milliToNumber, toMilli } from '../Payments/Payments.money';

/** `payment_links.resource_type` of a customer portal link (never read by upstream routes). */
export const OB_CUSTOMER_PORTAL_LINK_TYPE = 'ObCustomerPortal';
export const PORTAL_LINK_DEFAULT_DAYS = 30;
export const STATEMENT_MAX_MONTHS = 24;
export const STATEMENT_DEFAULT_MONTHS = 3;
export const PORTAL_PAID_MONTHS = 12;

export const PORTAL_RULE_ERRORS = {
  STATEMENT_RANGE_INVALID: 'PORTAL_STATEMENT_RANGE_INVALID',
} as const;

export class PortalRuleError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface PortalInvoiceInput {
  id: number;
  invoiceNo: string;
  invoiceDate: string | Date;
  dueDate?: string | Date | null;
  total: number | string;
  dueAmount: number | string;
  /** Sent to the customer (drafts never show in the portal). */
  delivered: boolean;
  voided: boolean;
}

export interface PortalInvoiceRow {
  id: number;
  invoiceNo: string;
  invoiceDate: string;
  dueDate: string | null;
  total: number;
  balanceDue: number;
  status: 'open' | 'overdue' | 'paid';
}

const day = (d: string | Date | null | undefined) =>
  d ? moment(d).format('YYYY-MM-DD') : null;

/**
 * Open and recently paid invoices of one customer, with the open and overdue balances summed in
 * integer milli-units. `today` is the organization's date (YYYY-MM-DD).
 */
export function portalInvoiceSummary(
  invoices: PortalInvoiceInput[],
  today: string,
) {
  const paidSince = moment(today)
    .subtract(PORTAL_PAID_MONTHS, 'months')
    .format('YYYY-MM-DD');
  const openInvoices: PortalInvoiceRow[] = [];
  const paidInvoices: PortalInvoiceRow[] = [];
  let openMilli = 0;
  let overdueMilli = 0;
  for (const i of invoices) {
    if (!i.delivered || i.voided) continue;
    const dueMilli = Math.max(toMilli(i.dueAmount ?? 0), 0);
    const invoiceDate = day(i.invoiceDate) as string;
    const dueDate = day(i.dueDate);
    const base = {
      id: i.id,
      invoiceNo: i.invoiceNo,
      invoiceDate,
      dueDate,
      total: milliToNumber(toMilli(i.total ?? 0)),
      balanceDue: milliToNumber(dueMilli),
    };
    if (dueMilli > 0) {
      const overdue = !!dueDate && dueDate < today;
      openMilli += dueMilli;
      if (overdue) overdueMilli += dueMilli;
      openInvoices.push({ ...base, status: overdue ? 'overdue' : 'open' });
    } else if (invoiceDate >= paidSince) {
      paidInvoices.push({ ...base, status: 'paid' });
    }
  }
  return {
    openInvoices,
    paidInvoices,
    openBalance: milliToNumber(openMilli),
    overdueBalance: milliToNumber(overdueMilli),
  };
}

const isDay = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  moment(v, 'YYYY-MM-DD', true).isValid();

/** Statement range for the portal: defaults to the last 3 months, at most 24 months, from <= to. */
export function resolveStatementRange(
  q: { from?: string; to?: string },
  today: string,
): { from: string; to: string } {
  const invalid = () =>
    new PortalRuleError(
      PORTAL_RULE_ERRORS.STATEMENT_RANGE_INVALID,
      `Choose dates in order, at most ${STATEMENT_MAX_MONTHS} months apart.`,
    );
  const to = q.to ?? today;
  if (!isDay(to)) throw invalid();
  const from =
    q.from ??
    moment(to)
      .subtract(STATEMENT_DEFAULT_MONTHS, 'months')
      .format('YYYY-MM-DD');
  if (!isDay(from) || from > to) throw invalid();
  const earliest = moment(to)
    .subtract(STATEMENT_MAX_MONTHS, 'months')
    .format('YYYY-MM-DD');
  if (from < earliest) throw invalid();
  return { from, to };
}
