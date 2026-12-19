import type { Job } from 'bullmq';

/** The part of a job that says which company it is for. */
export type JobInfo = Pick<Job, 'queueName' | 'name' | 'data'>;

interface JobRule {
  /** The jobs of the queue the rule is about. All of them when left out. */
  applies?: (job: JobInfo) => boolean;
  reason: string;
}

const scanNamed = (name: string): JobRule => ({
  applies: (job) => job.name === name,
  reason: 'Queues a job per company, and skips suspended companies itself.',
});

/**
 * Jobs that run whether or not a company is suspended, by queue. Every other
 * job waits while the company in its `organizationId` is suspended, so a new
 * queue needs no entry here. An entry that covers the work of a company must
 * skip suspended companies itself.
 */
export const JOBS_NOT_HELD: Record<string, JobRule> = {
  // Not for a company.
  'ob-feedback': {
    reason: 'Feedback goes to the operator of the installation.',
  },
  SendResetPasswordMailQueue: {
    reason: 'A user signs in to an account, which can have other companies.',
  },
  SendSignupVerificationMailQueue: {
    reason: 'A user signs in to an account, which can have other companies.',
  },
  WriteInventoryTransactionsGLEntriesQueue: {
    reason: 'The processor does nothing.',
  },

  // For a company: these check the suspension themselves.
  'delete-workspace': {
    reason:
      'Suspending cancels the deletion. The job checks that under the lock on the company, and does nothing.',
  },
  'ledger-analytics-sync': {
    reason:
      'Run later, its amounts could count twice. The job is dropped, and the company is marked to be rebuilt.',
  },
  'ob-held-webhooks': {
    reason:
      'The replay checks the suspension before each event, and the scan skips suspended companies.',
  },

  // For every company: these skip the suspended ones themselves.
  'idempotency-cleanup': {
    reason: 'Goes over all companies, and skips suspended ones itself.',
  },
  'ledger-analytics-reconcile': {
    applies: ({ data }) => !!data?.all || !data?.organizationId,
    reason: 'Goes over all companies, and skips suspended ones itself.',
  },
  'recurring-invoices': scanNamed('scan-recurring-invoices'),
  'recurring-journals': scanNamed('scan-recurring-journals'),
  'ob-recurring-transactions': scanNamed('scan-ob-recurring-transactions'),
  'ob-report-schedules': scanNamed('ob-report-schedules-scan'),
};

/** Its jobs name a bank connection instead of a company. */
export const PLAID_QUEUE = 'update-banking-plaid-transitions-query';

/** Whether the job says which company it is for. */
export const namesCompany = ({ queueName, data }: JobInfo): boolean =>
  !!(queueName === PLAID_QUEUE ? data?.plaidItemId : data?.organizationId);

export const isNotHeld = (job: JobInfo): boolean => {
  const rule = Object.prototype.hasOwnProperty.call(
    JOBS_NOT_HELD,
    job.queueName,
  )
    ? JOBS_NOT_HELD[job.queueName]
    : undefined;
  return !!rule && (rule.applies?.(job) ?? true);
};
