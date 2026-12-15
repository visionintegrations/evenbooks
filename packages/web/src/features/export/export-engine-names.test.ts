// Loads pluralize and lodash from packages/server on purpose: the test checks the names against the engine's own rule.
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EXPORT_LISTS, EXPORT_TRANSACTIONS } from './export-targets';

/**
 * The engine resolves `GET /api/export?resource=` to a model with
 * `upperFirst(camelCase(pluralize(resource, 1)))` (packages/server/src/modules/Import/_utils.ts
 * `sanitizeResourceName`). Load the engine's own lodash and pluralize so the rule here is the engine's rule.
 */
const serverRequire = createRequire(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../../../server/package.json'),
);
const pluralize = serverRequire('pluralize') as (word: string, count: number) => string;
const { camelCase, upperFirst } = serverRequire('lodash') as {
  camelCase: (s: string) => string;
  upperFirst: (s: string) => string;
};
const engineModelName = (resource: string) => upperFirst(camelCase(pluralize(resource, 1)));

/**
 * Exportable models registered in the engine: `@ExportableService({ name })` and the tenant model list in
 * packages/server/src/modules/Tenancy/TenancyModels/Tenancy.module.ts.
 */
const ENGINE_EXPORTABLE_MODELS = [
  'Account',
  'Bill',
  'BillPayment',
  'CreditNote',
  'Customer',
  'Expense',
  'Item',
  'ItemCategory',
  'ManualJournal',
  'PaymentReceived',
  'SaleEstimate',
  'SaleInvoice',
  'SaleReceipt',
  'VendorCredit',
  'Vendor',
];

describe('export resources match engine model names', () => {
  it.each([...EXPORT_LISTS, ...EXPORT_TRANSACTIONS].map((t) => [t.resource]))('%s', (resource) => {
    expect(ENGINE_EXPORTABLE_MODELS).toContain(engineModelName(resource));
  });
});
