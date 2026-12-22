import { ModelObject } from 'objection';
import { defaultTo, sumBy, get } from 'lodash';
import {
  IAgingPeriod,
  IAgingPeriodTotal,
  IAgingAmount,
  IAgingSummaryContact,
  IAgingSummaryQuery,
} from './AgingSummary.types';
import { AgingReport } from './AgingReport';
import { Customer } from '@/modules/Customers/models/Customer';
import { Vendor } from '@/modules/Vendors/models/Vendor';
import { Bill } from '@/modules/Bills/models/Bill';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { IARAgingSummaryCustomer } from '../ARAgingSummary/ARAgingSummary.types';
import { IFormatNumberSettings } from '../../types/Report.types';
import {
  asOfDate,
  overdueDaysAsOf,
} from '@/modules/ob/Aging/openDocumentsAsOf';
import type { AgingLedgerItem } from '@/modules/ob/Aging/agingLedgerItems';

export abstract class AgingSummaryReport extends AgingReport {
  readonly contacts: ModelObject<Customer | Vendor>[];
  readonly agingPeriods: IAgingPeriod[] = [];
  public baseCurrency: string;
  readonly query: IAgingSummaryQuery;
  readonly overdueInvoicesByContactId: Record<
    number,
    Array<ModelObject<Bill> | ModelObject<SaleInvoice>>
  >;
  readonly currentInvoicesByContactId: Record<
    number,
    Array<ModelObject<Bill> | ModelObject<SaleInvoice>>
  >;
  /**
   * Evenbooks: credits, journal lines and other amounts of the A/R (A/P) ledger that are not in the
   * open invoices (bills). Each is aged by its own date.
   */
  protected ledgerItemsByContactId: Record<number, AgingLedgerItem[]> = {};

  /**
   * The ledger keeps three decimals; drops the noise of adding floats.
   */
  protected roundAmount(amount: number): number {
    // `+ 0` turns -0 into 0.
    return Math.round(amount * 1000) / 1000 + 0;
  }

  /**
   * The contact's ledger items dated before the report date (overdue), or on it.
   */
  private getLedgerItems(contactId: number, overdue: boolean) {
    const asDate = asOfDate(this.query.asDate);
    return (this.ledgerItemsByContactId[contactId] ?? [])
      .map(({ date, amount }) => ({
        amount,
        overdueDays: overdueDaysAsOf(date, asDate),
      }))
      .filter((item) => item.overdueDays > 0 === overdue);
  }

  /**
   * Whether any column of the contact has an amount. An open invoice and a credit that cancel out
   * are both still open, so such a contact stays in the report. Under half a cent is exchange
   * rounding: the row would show zeros. The report total still counts it.
   */
  protected isNoneZeroContact(contact: IAgingSummaryContact): boolean {
    return [
      contact.total,
      contact.current,
      ...contact.aging.map((period) => period.total),
    ].some(({ amount }) => Math.abs(amount) >= 0.005);
  }

  /**
   * Setes initial aging periods to the contact.
   * @return {IAgingPeriodTotal[]}
   */
  protected getInitialAgingPeriodsTotal(): IAgingPeriodTotal[] {
    return this.agingPeriods.map((agingPeriod) => ({
      ...agingPeriod,
      total: this.formatAmount(0),
    }));
  }

  /**
   * Calculates the given contact aging periods.
   * @param {number} contactId - Contact id.
   * @return {IAgingPeriodTotal[]}
   */
  protected getContactAgingPeriods(contactId: number): IAgingPeriodTotal[] {
    const unpaidInvoices = this.getUnpaidInvoicesByContactId(contactId);
    const initialAgingPeriods = this.getInitialAgingPeriodsTotal();

    const documentPeriods = unpaidInvoices.reduce(
      (agingPeriods: IAgingPeriodTotal[], unpaidInvoice) => {
        const newAgingPeriods = this.getContactAgingDueAmount(
          agingPeriods,
          unpaidInvoice.dueAmountLocal,
          // Evenbooks: days overdue on the report date, not today.
          overdueDaysAsOf(unpaidInvoice.dueDate, asOfDate(this.query.asDate)),
        );
        return newAgingPeriods;
      },
      initialAgingPeriods,
    );
    return this.getLedgerItems(contactId, true).reduce(
      (agingPeriods, item) =>
        this.getContactAgingDueAmount(
          agingPeriods,
          item.amount,
          item.overdueDays,
        ),
      documentPeriods,
    );
  }

  /**
   * Sets the contact aging due amount to the table.
   * @param {IAgingPeriodTotal} agingPeriods - Aging periods.
   * @param {number} dueAmount - Due amount in base currency.
   * @param {number} overdueDays - Overdue days.
   * @return {IAgingPeriodTotal[]}
   */
  protected getContactAgingDueAmount(
    agingPeriods: IAgingPeriodTotal[],
    dueAmount: number,
    overdueDays: number,
  ): IAgingPeriodTotal[] {
    const newAgingPeriods = agingPeriods.map((agingPeriod) => {
      const isInAgingPeriod =
        agingPeriod.beforeDays <= overdueDays &&
        (!agingPeriod.toDays || overdueDays <= agingPeriod.toDays);

      const total: number = isInAgingPeriod
        ? this.roundAmount(agingPeriod.total.amount + dueAmount)
        : agingPeriod.total.amount;

      return {
        ...agingPeriod,
        total: this.formatAmount(total),
      };
    });
    return newAgingPeriods;
  }

  /**
   * Retrieve the aging period total object.
   * @param {number} amount
   * @param {IFormatNumberSettings} settings - Override the format number settings.
   * @return {IAgingAmount}
   */
  protected formatAmount(
    amount: number,
    settings: IFormatNumberSettings = {},
  ): IAgingAmount {
    return {
      amount,
      formattedAmount: this.formatNumber(amount, settings),
      currencyCode: this.baseCurrency,
    };
  }

  /**
   * Retrieve the aging period total object.
   * @param {number} amount
   * @param {IFormatNumberSettings} settings - Override the format number settings.
   * @return {IAgingPeriodTotal}
   */
  protected formatTotalAmount(
    amount: number,
    settings: IFormatNumberSettings = {},
  ): IAgingAmount {
    return this.formatAmount(amount, {
      money: true,
      excerptZero: false,
      ...settings,
    });
  }

  /**
   * Calculates the total of the aging period by the given index.
   * @param {number} index
   * @return {number}
   */
  protected getTotalAgingPeriodByIndex(
    contactsAgingPeriods: any,
    index: number,
  ): number {
    return this.contacts.reduce((acc, _contact) => {
      const totalPeriod = contactsAgingPeriods[index]
        ? contactsAgingPeriods[index].total
        : 0;

      return acc + totalPeriod;
    }, 0);
  }

  /**
   * Retrieve the due invoices by the given contact id.
   * @param  {number} contactId -
   * @return {(ISaleInvoice | IBill)[]}
   */
  protected getUnpaidInvoicesByContactId(
    contactId: number,
  ): (ModelObject<SaleInvoice> | ModelObject<Bill>)[] {
    return defaultTo(this.overdueInvoicesByContactId[contactId], []);
  }

  /**
   * Retrieve total aging periods of the report.
   * @return {(IAgingPeriodTotal & IAgingPeriod)[]}
   */
  protected getTotalAgingPeriods(
    contactsAgingPeriods: IARAgingSummaryCustomer[],
  ): IAgingPeriodTotal[] {
    return this.agingPeriods.map((agingPeriod, index) => {
      const total = sumBy(
        contactsAgingPeriods,
        (summary: IARAgingSummaryCustomer) => {
          const aging = summary.aging[index];

          if (!aging) {
            return 0;
          }
          return aging.total.amount;
        },
      );

      return {
        ...agingPeriod,
        total: this.formatTotalAmount(this.roundAmount(total)),
      };
    });
  }

  /**
   * Retrieve the current invoices by the given contact id.
   * @param {number} contactId - Specific contact id.
   * @return {(ISaleInvoice | IBill)[]}
   */
  protected getCurrentInvoicesByContactId(
    contactId: number,
  ): (ModelObject<SaleInvoice> | ModelObject<Bill>)[] {
    return get(this.currentInvoicesByContactId, contactId, []);
  }

  /**
   * Retrieve the contact total due amount.
   * @param {number} contactId - Specific contact id.
   * @return {number}
   */
  protected getContactCurrentTotal(contactId: number): number {
    const currentInvoices = this.getCurrentInvoicesByContactId(contactId);
    return this.roundAmount(
      sumBy(currentInvoices, (invoice) => invoice.dueAmountLocal) +
        sumBy(this.getLedgerItems(contactId, false), 'amount'),
    );
  }

  /**
   * Retrieve to total sumation of the given contacts summeries sections.
   * @param {IARAgingSummaryCustomer[]} contactsSections -
   * @return {number}
   */
  protected getTotalCurrent(contactsSummaries: IAgingSummaryContact[]): number {
    return this.roundAmount(
      sumBy(contactsSummaries, (summary) => summary.current.amount),
    );
  }

  /**
   * Retrieve the total of the given aging periods.
   * @param {IAgingPeriodTotal[]} agingPeriods
   * @return {number}
   */
  protected getAgingPeriodsTotal(agingPeriods: IAgingPeriodTotal[]): number {
    return sumBy(agingPeriods, (period) => period.total.amount);
  }

  /**
   * Retrieve total of contacts totals.
   * @param {IAgingSummaryContact[]} contactsSummaries
   */
  protected getTotalContactsTotals(
    contactsSummaries: IAgingSummaryContact[],
  ): number {
    return this.roundAmount(
      sumBy(contactsSummaries, (summary) => summary.total.amount),
    );
  }
}
