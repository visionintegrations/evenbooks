import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Contact } from '@/modules/Contacts/models/Contact';
import { ObEmployee } from '../Projects/models/ObEmployee.model';
import { ObTimeActivity } from './models/ObTimeActivity.model';
import {
  ProjectTagged,
  resolveTimeInvoiceProject,
  timeInvoiceEntries,
  validateTimeForInvoice,
} from './time.utils';
import { PendingTimeLink, versionOf } from './Time.context';

/**
 * Evenbooks M7.2: turns billable time entries into invoice lines for the B3 invoice
 * wrapper (`time_activity_ids`). The link itself is written by TimeInvoiceLinkSubscriber
 * inside the engine's transaction, under row locks.
 */
@Injectable()
export class TimeBillingService {
  constructor(
    @Inject(ObTimeActivity.name)
    private readonly timeModel: TenantModelProxy<typeof ObTimeActivity>,
    @Inject(ObEmployee.name)
    private readonly employeeModel: TenantModelProxy<typeof ObEmployee>,
    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,
  ) {}

  private async workerNames(rows: ObTimeActivity[]) {
    const names = new Map<string, string>();
    const emp = rows
      .filter((r) => r.workerType === 'employee')
      .map((r) => r.workerId);
    const ven = rows
      .filter((r) => r.workerType === 'vendor')
      .map((r) => r.workerId);
    if (emp.length) {
      for (const e of await this.employeeModel().query().whereIn('id', emp)) {
        names.set(`employee:${e.id}`, e.displayName);
      }
    }
    if (ven.length) {
      for (const v of await this.contactModel().query().whereIn('id', ven)) {
        names.set(`vendor:${v.id}`, (v as any).displayName);
      }
    }
    return names;
  }

  /**
   * Validates the requested entries and builds their invoice lines, numbered after
   * the highest `index` already in `entries`. `projectId` is the invoice header project
   * to save: the entries' shared project when the header has none (AR3a).
   */
  public async appendLines(
    ids: number[],
    customerId: number,
    entries: any[],
    invoiceId?: number,
    headerProjectId?: number | null,
  ): Promise<{
    appended: any[];
    pending: PendingTimeLink | null;
    projectId: number | null;
    /** The pulled entries' own projects, for the invoice-wide project check (M7-3b). */
    projectRows: ProjectTagged[];
  }> {
    const header = headerProjectId ? Number(headerProjectId) : null;
    if (!ids.length) {
      return {
        appended: [],
        pending: null,
        projectId: header,
        projectRows: [],
      };
    }
    const rows = await this.timeModel().query().whereIn('id', ids);
    validateTimeForInvoice(rows as any, ids, customerId, invoiceId);
    const projectId = resolveTimeInvoiceProject(rows as any, header);
    const ordered = ids.map((id) => rows.find((r) => r.id === id)!);
    const start = entries.reduce(
      (m, e, i) => Math.max(m, Number(e?.index) || i + 1),
      0,
    );
    const appended = timeInvoiceEntries(
      ordered as any,
      start,
      await this.workerNames(ordered),
    ).map((line, i) => {
      const tags = ordered[i].trackingCategories;
      return Array.isArray(tags) && tags.length
        ? { ...line, trackingCategories: tags }
        : line;
    });
    return {
      appended,
      projectId,
      projectRows: ordered.map((r) => ({ id: r.id, projectId: r.projectId })),
      pending: {
        ids,
        versions: new Map(ordered.map((r) => [r.id, versionOf(r.updatedAt)])),
        indexes: appended.map((l) => l.index),
      },
    };
  }
}
