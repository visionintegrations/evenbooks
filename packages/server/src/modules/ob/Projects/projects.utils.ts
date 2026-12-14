/**
 * Evenbooks M7.2: pure rules for projects (non-posting records that tag transactions).
 * See docs/evenbooks/design/m7-projects-time.md.
 */
import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

export type ProjectStatus = 'in_progress' | 'completed' | 'canceled';
export const PROJECT_STATUSES: ProjectStatus[] = [
  'in_progress',
  'completed',
  'canceled',
];

export enum ProjectError {
  PROJECT_NOT_FOUND = 'PROJECT_NOT_FOUND',
  PROJECT_CUSTOMER_REQUIRED = 'PROJECT_CUSTOMER_REQUIRED',
  PROJECT_NAME_REQUIRED = 'PROJECT_NAME_REQUIRED',
  PROJECT_NAME_TAKEN = 'PROJECT_NAME_TAKEN',
  PROJECT_CUSTOMER_MISMATCH = 'PROJECT_CUSTOMER_MISMATCH',
  PROJECT_NOT_ACTIVE = 'PROJECT_NOT_ACTIVE',
  PROJECT_HAS_TRANSACTIONS = 'PROJECT_HAS_TRANSACTIONS',
  PROJECT_STATUS_INVALID = 'PROJECT_STATUS_INVALID',
  PROJECT_DATES_INVALID = 'PROJECT_DATES_INVALID',
  PROJECT_INVOICE_LINE_PROJECT = 'PROJECT_INVOICE_LINE_PROJECT',
  EMPLOYEE_NOT_FOUND = 'EMPLOYEE_NOT_FOUND',
  EMPLOYEE_NAME_TAKEN = 'EMPLOYEE_NAME_TAKEN',
  EMPLOYEE_IN_USE = 'EMPLOYEE_IN_USE',
  EMPLOYEE_INACTIVE = 'EMPLOYEE_INACTIVE',
  WORKER_NOT_FOUND = 'WORKER_NOT_FOUND',
  COST_RATE_DUPLICATE_DATE = 'COST_RATE_DUPLICATE_DATE',
  COST_RATE_EMPLOYEES_ONLY = 'COST_RATE_EMPLOYEES_ONLY',
}

const MESSAGES: Record<ProjectError, string> = {
  PROJECT_NOT_FOUND: 'The project was not found.',
  PROJECT_CUSTOMER_REQUIRED: 'A project needs an active customer.',
  PROJECT_NAME_REQUIRED: 'Enter a project name.',
  PROJECT_NAME_TAKEN: 'This customer already has a project with that name.',
  PROJECT_CUSTOMER_MISMATCH:
    'The project belongs to another customer than the transaction.',
  PROJECT_NOT_ACTIVE:
    'The project is canceled. Reopen it before adding transactions to it.',
  PROJECT_HAS_TRANSACTIONS:
    'The project has transactions or time. Set it to Canceled instead.',
  PROJECT_STATUS_INVALID: 'That status change is not allowed.',
  PROJECT_DATES_INVALID: 'The end date must be on or after the start date.',
  PROJECT_INVOICE_LINE_PROJECT:
    'Set the project on the invoice itself, not on its lines.',
  EMPLOYEE_NOT_FOUND: 'The employee was not found.',
  EMPLOYEE_NAME_TAKEN: 'Another employee already uses that display name.',
  EMPLOYEE_IN_USE:
    'The employee has time entries. Make the employee inactive instead.',
  EMPLOYEE_INACTIVE: 'The employee is inactive.',
  WORKER_NOT_FOUND: 'The employee or vendor was not found.',
  COST_RATE_DUPLICATE_DATE: 'Two cost rates start on the same date.',
  COST_RATE_EMPLOYEES_ONLY:
    'Cost rates apply to employees. Vendor costs reach projects through their bills and expenses.',
};

export function projectError(type: ProjectError, payload?: unknown) {
  const notFound = [
    ProjectError.PROJECT_NOT_FOUND,
    ProjectError.EMPLOYEE_NOT_FOUND,
    ProjectError.WORKER_NOT_FOUND,
  ].includes(type);
  return new ServiceError(
    type,
    MESSAGES[type],
    payload,
    notFound ? HttpStatus.NOT_FOUND : HttpStatus.BAD_REQUEST,
  );
}

const TRANSITIONS: Record<ProjectStatus, ProjectStatus[]> = {
  in_progress: ['completed', 'canceled'],
  completed: ['in_progress', 'canceled'],
  canceled: ['in_progress'],
};

/** In progress → Completed or Canceled; both are reversible (Canceled reopens to In progress). */
export const canTransition = (
  from: string | null | undefined,
  to: string,
): boolean =>
  (TRANSITIONS[(from || 'in_progress') as ProjectStatus] || []).includes(
    to as ProjectStatus,
  );

export interface ProjectLike {
  id: number;
  contactId: number;
  status?: string | null;
}

/**
 * Validates the projects a document is tagged with.
 * @param projects   the projects found for `ids`
 * @param ids        project ids on the document (header and/or lines)
 * @param customerId when set (sales documents), every project must belong to it
 * @param allowedInactive ids the document already carried before this edit
 */
export function validateDocumentProjects(
  projects: ProjectLike[],
  ids: number[],
  customerId: number | null,
  allowedInactive: number[] = [],
) {
  const byId = new Map(projects.map((p) => [Number(p.id), p]));
  for (const id of new Set(ids.map(Number))) {
    const project = byId.get(id);
    if (!project) throw projectError(ProjectError.PROJECT_NOT_FOUND, { id });
    if (
      customerId !== null &&
      Number(project.contactId) !== Number(customerId)
    ) {
      throw projectError(ProjectError.PROJECT_CUSTOMER_MISMATCH, { id });
    }
    if (project.status === 'canceled' && !allowedInactive.includes(id)) {
      throw projectError(ProjectError.PROJECT_NOT_ACTIVE, { id });
    }
  }
}

/** Distinct non-null project ids. */
export const projectIdsOf = (
  values: Array<number | string | null | undefined>,
): number[] => [
  ...new Set(
    values.filter((v) => v !== null && v !== undefined && v !== '').map(Number),
  ),
];

/** Header `projectId` plus every line's `projectId` (entries or categories) of a document DTO. */
export const documentProjectIds = (dto: any): number[] =>
  projectIdsOf([
    dto?.projectId,
    ...((dto?.entries || []) as any[]).map((e) => e?.projectId),
    ...((dto?.categories || []) as any[]).map((e) => e?.projectId),
  ]);

/**
 * v1: an invoice is tagged with a project on its header only (its GL rows take the
 * header project), so a project on an invoice line is refused.
 */
export function assertNoInvoiceLineProjects(dto: any) {
  const lines = (dto?.entries || []) as any[];
  if (projectIdsOf(lines.map((e) => e?.projectId)).length) {
    throw projectError(ProjectError.PROJECT_INVOICE_LINE_PROJECT);
  }
}

/** The employee fields a role with only TimeActivity View may see (to pick a worker). */
export const limitEmployeeFields = <
  T extends { id: number; displayName: string; active: boolean },
>(
  e: T,
): { id: number; displayName: string; active: boolean } => ({
  id: e.id,
  displayName: e.displayName,
  active: e.active,
});
