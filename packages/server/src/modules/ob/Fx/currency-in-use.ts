import { HttpStatus } from '@nestjs/common';
import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';

export const CURRENCY_IN_USE = 'CURRENCY_IN_USE';

const TRANSACTIONS = 'transactions';

/**
 * Every tenant table that stores a currency_code referencing a currency, with
 * the generic label reported when it blocks a delete. Checked in order; the
 * first hit wins. The currency's own tables (currencies, exchange_rates,
 * ob_exchange_rates) are not usage and are left out. `items` is absent on
 * purpose: tenant migration 20220128121920 drops items.currency_code.
 */
export const CURRENCY_USAGE_TABLES: ReadonlyArray<
  [table: string, usedBy: string]
> = [
  ['contacts', 'customers or vendors'],
  ['accounts', 'accounts'],
  // Upstream transactions.
  ['accounts_transactions', TRANSACTIONS],
  ['manual_journals', TRANSACTIONS],
  ['expenses_transactions', TRANSACTIONS],
  ['sales_invoices', TRANSACTIONS],
  ['sales_estimates', TRANSACTIONS],
  ['sales_receipts', TRANSACTIONS],
  ['payment_receives', TRANSACTIONS],
  ['credit_notes', TRANSACTIONS],
  ['refund_credit_note_transactions', TRANSACTIONS],
  ['bills', TRANSACTIONS],
  ['bills_payments', TRANSACTIONS],
  ['vendor_credits', TRANSACTIONS],
  ['refund_vendor_credit_transactions', TRANSACTIONS],
  ['cashflow_transactions', TRANSACTIONS],
  ['uncategorized_cashflow_transactions', TRANSACTIONS],
  ['bill_located_costs', TRANSACTIONS],
  // Evenbooks transactions, schedules and templates.
  ['recurring_invoices', TRANSACTIONS],
  ['recurring_journals', TRANSACTIONS],
  ['manual_journal_templates', TRANSACTIONS],
  ['ob_bank_deposits', TRANSACTIONS],
  ['ob_delayed_transactions', TRANSACTIONS],
  ['ob_statements', TRANSACTIONS],
  ['ob_tax_payments', TRANSACTIONS],
  ['ob_customer_deposits', TRANSACTIONS],
  ['ob_bank_feed_postings', TRANSACTIONS],
  ['ob_payment_intents', TRANSACTIONS],
  ['ob_payment_refunds', TRANSACTIONS],
  ['ob_payment_fees', TRANSACTIONS],
  ['ob_billable_charges', TRANSACTIONS],
  ['ob_bill_approvals', TRANSACTIONS],
  ['ob_purchase_orders', TRANSACTIONS],
  ['ob_credit_card_credits', TRANSACTIONS],
];

/**
 * Evenbooks M8-FX: a currency carried by any customer, vendor, account or
 * transaction cannot be deleted. One indexed-or-small `first()` per table on
 * the tenant connection, stopping at the first hit. Throws CURRENCY_IN_USE (400)
 * naming the kind of record that uses it, never the table.
 */
export const assertCurrencyNotInUse = async (
  tenantKnex: () => Knex,
  currencyCode: string,
): Promise<void> => {
  const knex = tenantKnex();
  for (const [table, usedBy] of CURRENCY_USAGE_TABLES) {
    const row = await knex(table)
      .where('currency_code', currencyCode)
      .select('id')
      .first();
    if (!row) continue;

    throw new ServiceError(
      CURRENCY_IN_USE,
      `${currencyCode} can't be deleted: it is used by ${usedBy}.`,
      { currencyCode, usedBy: [usedBy] },
      HttpStatus.BAD_REQUEST,
    );
  }
};

/** An exchange-rate feed is configured when the operator set an Open Exchange Rates app id. */
export const isFxFeedConfigured = (
  env: NodeJS.ProcessEnv = process.env,
): boolean => !!env.OPEN_EXCHANGE_RATE_APP_ID?.trim();
