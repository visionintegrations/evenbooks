import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import * as ledger from '@/modules/Analytics/Analytics.constants';
import * as auth from '@/modules/Auth/Auth.constants';
import { UpdateBankingPlaidTransitionsQueueJob } from '@/modules/BankingPlaid/types/BankingPlaid.types';
import * as journals from '@/modules/EE/RecurringJournals/RecurringJournal.types';
import { DeleteWorkspaceQueue } from '@/modules/EE/Workspaces/Workspaces.types';
import * as cost from '@/modules/InventoryCost/types/InventoryCost.types';
import * as feedback from '@/modules/ob/Feedback/Feedback.constants';
import * as held from '@/modules/ob/HeldWebhooks/HeldWebhooksQueue.service';
import * as recurring from '@/modules/ob/RecurringTransactions/RecurringTransactions.types';
import * as reports from '@/modules/ob/ReportSchedules/ReportSchedules.types';
import * as invoices from '@/modules/RecurringInvoices/RecurringInvoice.types';
import { isNotHeld, JOBS_NOT_HELD, PLAID_QUEUE } from './tenantJobs';

/**
 * Processors that don't take the company from `organizationId` in their job.
 * A new processor must read it from there, or be listed here and in
 * `tenantJobs.ts` with its reason.
 */
const NO_ORGANIZATION_ID = [
  'modules/Auth/processors/SendResetPasswordMail.processor.ts',
  'modules/Auth/processors/SendSignupVerificationMail.processor.ts',
  'modules/BankingPlaid/jobs/PlaidFetchTransactionsJob.ts',
  'modules/Idempotency/IdempotencyCleanup.processor.ts',
  'modules/InventoryCost/processors/WriteInventoryTransactionsGLEntries.processor.ts',
  'modules/ob/Feedback/Feedback.processor.ts',
  'modules/ob/HeldWebhooks/HeldWebhooks.processor.ts',
];
/** Work that runs on a timer or a worker outside `@Processor`. */
const OTHER_BACKGROUND_WORK = [
  // Temporary uploads expire after an hour for everyone. Opens no books.
  'modules/Import/jobs/ImportDeleteExpiredFilesJob.ts',
  // Only undoes the mark of a deletion, in the system database.
  'modules/ob/CompanyDeletion/CompanyDeletionSweep.service.ts',
];

const READS_COMPANY =
  /job\.data\.organizationId|\{[^{}]*\borganizationId\b[^{}]*\}\s*=\s*job\.data\b/;
const SRC = join(__dirname, '../../../..');
const sources = (dir: string): [string, string][] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.ts$/.test(entry.name) && !/\.(spec|d)\.ts$/.test(entry.name)
      ? [[relative(SRC, path).replace(/\\/g, '/'), readFileSync(path, 'utf8')]]
      : [];
  });

describe('which jobs wait while a company is suspended', () => {
  const files = sources(SRC);
  const matching = (test: RegExp) =>
    files.filter(([, code]) => test.test(code));

  it('every processor names its company, or is listed', () => {
    const processors = matching(/^@Processor\(/m);
    expect(processors.length).toBeGreaterThan(20);
    const found = processors
      .filter(([, code]) => !READS_COMPANY.test(code))
      .map(([path]) => path);
    expect(found.sort()).toEqual([...NO_ORGANIZATION_ID].sort());
  });

  it('nothing else runs in the background', () => {
    const found = matching(
      /^\s*@(?:Cron|Interval)\(|\bsetInterval\(|\bnew Worker\(/m,
    ).map(([path]) => path);
    expect(found.sort()).toEqual(OTHER_BACKGROUND_WORK);
  });

  it('lists queues that exist', () => {
    expect(Object.keys(JOBS_NOT_HELD).sort()).toEqual(
      [
        feedback.OB_FEEDBACK_QUEUE,
        auth.SendResetPasswordMailQueue,
        auth.SendSignupVerificationMailQueue,
        cost.WriteInventoryTransactionsGLEntriesQueue,
        'idempotency-cleanup',
        DeleteWorkspaceQueue,
        ledger.LedgerAnalyticsSyncQueue,
        ledger.LedgerAnalyticsReconcileQueue,
        invoices.RECURRING_INVOICES_QUEUE,
        journals.RECURRING_JOURNALS_QUEUE,
        recurring.OB_RECURRING_QUEUE,
        reports.OB_REPORT_SCHEDULE_QUEUE,
        held.OB_HELD_WEBHOOKS_QUEUE,
      ].sort(),
    );
    expect(PLAID_QUEUE).toBe(UpdateBankingPlaidTransitionsQueueJob);
  });

  it.each([
    [
      invoices.RECURRING_INVOICES_QUEUE,
      invoices.RECURRING_INVOICES_SCAN_JOB,
      invoices.RECURRING_INVOICES_PROCESS_TENANT_JOB,
    ],
    [
      journals.RECURRING_JOURNALS_QUEUE,
      journals.RECURRING_JOURNALS_SCAN_JOB,
      journals.RECURRING_JOURNALS_PROCESS_TENANT_JOB,
    ],
    [
      recurring.OB_RECURRING_QUEUE,
      recurring.OB_RECURRING_SCAN_JOB,
      recurring.OB_RECURRING_TENANT_JOB,
    ],
    [
      reports.OB_REPORT_SCHEDULE_QUEUE,
      reports.OB_REPORT_SCHEDULE_SCAN_JOB,
      reports.OB_REPORT_SCHEDULE_TENANT_JOB,
    ],
  ])(
    '%s: runs the scan, holds the job of a company',
    (queueName, scan, one) => {
      expect(isNotHeld({ queueName, name: scan, data: {} })).toBe(true);
      const data = { organizationId: 'org-1' };
      expect(isNotHeld({ queueName, name: one, data })).toBe(false);
    },
  );

  it('holds a ledger rebuild of one company only', () => {
    const held = (data: object) =>
      !isNotHeld({ queueName: 'ledger-analytics-reconcile', name: 'x', data });
    expect([held({}), held({ all: true })]).toEqual([false, false]);
    expect(held({ organizationId: 'org-1' })).toBe(true);
  });
});
