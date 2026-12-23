import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

/**
 * A request, job or webhook gets into a company's books by setting
 * `organizationId` in CLS. Public requests do that with
 * `PublicCompanyService.enter`, which refuses a suspended company. A new file
 * that sets it directly must use `enter`, or be listed here with its reason.
 */
const ALLOWED = [
  // The one way in for public requests.
  'modules/ob/TenantSuspension/PublicCompany.service.ts',

  // Checked by the guards, or by the service itself, or a new company.
  'modules/App/App.module.ts',
  'modules/Auth/commands/AuthApiKeyAuthorization.service.ts',
  'modules/Auth/commands/AuthSignup.service.ts',
  'modules/Organization/commands/BuildOrganization.service.ts',
  'modules/UsersModule/commands/AcceptInviteUser.service.ts',

  // Webhooks: they ask `HeldWebhooksService.hold` first.
  'modules/StripePayment/subscribers/StripeWebhooksSubscriber.ts',
  'modules/ob/Payments/PaymentSettlement.service.ts',

  // Its callers are found by `actAs` below, and listed above.
  'modules/ob/ActingUser/ActingUser.service.ts',

  // Only reads whether the company deactivated the user, in its own context.
  'modules/ob/MemberAccess/MemberAccess.service.ts',

  // Only reads members and roles for the operator, suspended or not.
  'modules/ob/SystemPeople/CompanyMembers.service.ts',

  // Jobs: held by `TenantJobGate` (see tenantJobs.spec.ts).
  'modules/BankingTranasctionsRegonize/jobs/RecognizeTransactionsJob.ts',
  'modules/CreditNotes/processors/SendCreditNoteMail.processor.ts',
  'modules/EE/RecurringJournals/processors/RecurringJournals.processor.ts',
  'modules/EE/Workspaces/processors/DeleteWorkspace.processor.ts',
  'modules/InventoryCost/processors/ComputeItemCost.processor.ts',
  'modules/ItemReorderPoints/processors/ItemReorderPointNotification.processor.ts',
  'modules/Organization/processors/OrganizationBuild.processor.ts',
  'modules/PaymentReceived/processors/PaymentReceivedMailNotification.processor.ts',
  'modules/RecurringInvoices/processors/RecurringInvoices.processor.ts',
  'modules/SMS/SMS.processor.ts',
  'modules/SaleEstimates/processes/SendSaleEstimateMail.process.ts',
  'modules/SaleInvoices/processors/SendSaleInvoiceMail.processor.ts',
  'modules/SaleReceipts/processes/SendSaleReceiptMail.process.ts',
  'modules/UsersModule/processors/SendInviteUserMail.processor.ts',
  'modules/Webhooks/processors/WebhookDelivery.processor.ts',
  'modules/ob/RecurringTransactions/RecurringTransactions.processor.ts',
  'modules/ob/ReportSchedules/ReportSchedules.processor.ts',
];

// `cls.set('organizationId', ...)` on one line or several, and a whole context
// handed to `cls.runWith(...)`, or `actingUser.actAs(...)`, which sets it.
const SETS =
  /\.set\(\s*(['"`])organizationId\1|\b(?:cls|clsService)\??\.runWith\(|\bactingUser\.actAs\(/;

// Plaid: runs a webhook with a context of its own, and asks `hold` there.
const RUNS_WITH = [
  'modules/BankingPlaid/command/SetupPlaidItemTenant.service.ts',
];

// Opens the database of a company without CLS.
const OPENS = /\b(?:createTenantKnex|getTenantKnex)\(/;
const OPENS_IN = [
  'modules/Analytics/services/TenantConnectionFactory.ts', // Defines them.
  'modules/Analytics/jobs/LedgerSync.processor.ts', // Checks the company.
  // Its callers check: LedgerReconcileProcessor, and a command that the
  // operator runs by hand.
  'modules/Analytics/services/LedgerAnalyticsSync.service.ts',
  'modules/Idempotency/IdempotencyCleanup.processor.ts', // Checks each company.
];

const SRC = join(__dirname, '../../..');

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.ts$/.test(entry.name) && !/\.(spec|d)\.ts$/.test(entry.name)
      ? [path]
      : [];
  });

describe('switching a request to a company', () => {
  it('recognizes the ways to do it', () => {
    expect(`this.cls.set('organizationId', id)`).toMatch(SETS);
    expect(`cls.set(\n  "organizationId",\n  id)`).toMatch(SETS);
    expect(`this.clsService.runWith(context, run)`).toMatch(SETS);
    expect(`this.cls.get('organizationId')`).not.toMatch(SETS);
  });

  it('opens a company database directly in the listed files only', () => {
    const found = sourceFiles(SRC)
      .filter((path) => OPENS.test(readFileSync(path, 'utf8')))
      .map((path) => relative(SRC, path).replace(/\\/g, '/'));
    expect(found.sort()).toEqual([...OPENS_IN].sort());
  });

  it('happens in the listed files only', () => {
    const found = sourceFiles(SRC)
      .filter((path) => SETS.test(readFileSync(path, 'utf8')))
      .map((path) => relative(SRC, path).replace(/\\/g, '/'));
    expect(found.sort()).toEqual([...ALLOWED, ...RUNS_WITH].sort());
  });
});
