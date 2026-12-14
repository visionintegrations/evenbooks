import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import { ObProject } from './models/ObProject.model';
import {
  assertNoInvoiceLineProjects,
  documentProjectIds,
  projectIdsOf,
  validateDocumentProjects,
} from './projects.utils';

/**
 * Evenbooks M7.2 (AR2): every project a document is tagged with exists, is not
 * canceled (unless the document already carried it) and, on invoices, belongs to the
 * invoice's customer. Invoices carry a project on the header only (v1). Runs inside the engine's transaction before it writes.
 */
@Injectable()
export class ProjectTagsSubscriber {
  constructor(
    @Inject(ObProject.name)
    private readonly projectModel: TenantModelProxy<typeof ObProject>,
  ) {}

  private async validate(
    ids: number[],
    customerId: number | null,
    trx: Knex.Transaction,
    allowedInactive: number[] = [],
  ) {
    if (!ids.length) return;
    // Share lock: documents tagging the same project don't wait on each other, but a
    // project edit (FOR UPDATE) waits until this document commits, and vice versa.
    const projects = await this.projectModel()
      .query(trx)
      .whereIn('id', ids)
      .forShare();
    validateDocumentProjects(projects, ids, customerId, allowedInactive);
  }

  @OnEvent(events.saleInvoice.onCreating, { suppressErrors: false })
  async onInvoiceCreating({ saleInvoiceDTO, trx }: any) {
    // v1: header project only; it must belong to the invoice's customer.
    assertNoInvoiceLineProjects(saleInvoiceDTO);
    await this.validate(
      documentProjectIds(saleInvoiceDTO),
      Number(saleInvoiceDTO?.customerId),
      trx,
    );
  }

  @OnEvent(events.saleInvoice.onEditing, { suppressErrors: false })
  async onInvoiceEditing({ saleInvoiceDTO, oldSaleInvoice, trx }: any) {
    assertNoInvoiceLineProjects(saleInvoiceDTO);
    await this.validate(
      documentProjectIds(saleInvoiceDTO),
      Number(saleInvoiceDTO?.customerId),
      trx,
      await this.oldDocumentProjects(trx, 'SaleInvoice', oldSaleInvoice),
    );
  }

  @OnEvent(events.bill.onCreating, { suppressErrors: false })
  async onBillCreating({ billDTO, trx }: any) {
    await this.validate(documentProjectIds(billDTO), null, trx);
  }

  @OnEvent(events.bill.onEditing, { suppressErrors: false })
  async onBillEditing({ billDTO, oldBill, trx }: any) {
    await this.validate(
      documentProjectIds(billDTO),
      null,
      trx,
      await this.oldDocumentProjects(trx, 'Bill', oldBill),
    );
  }

  /** Header project plus the line projects the document carried before this edit. */
  private async oldDocumentProjects(
    trx: Knex.Transaction,
    referenceType: string,
    oldDoc: any,
  ): Promise<number[]> {
    if (!oldDoc?.id) return projectIdsOf([oldDoc?.projectId]);
    const rows = await trx('itemsEntries')
      .where('referenceType', referenceType)
      .where('referenceId', oldDoc.id)
      .select('projectId');
    return projectIdsOf([
      oldDoc.projectId,
      ...rows.map((r: any) => r.projectId),
    ]);
  }

  @OnEvent(events.expenses.onCreating, { suppressErrors: false })
  async onExpenseCreating({ expenseDTO, trx }: any) {
    const lines = (expenseDTO?.categories || []) as any[];
    await this.validate(projectIdsOf(lines.map((l) => l.projectId)), null, trx);
  }

  @OnEvent(events.expenses.onEditing, { suppressErrors: false })
  async onExpenseEditing({ expenseDTO, oldExpense, trx }: any) {
    const lines = (expenseDTO?.categories || []) as any[];
    const old = await this.oldLineProjects(
      trx,
      'expenseTransactionCategories',
      'expenseId',
      oldExpense?.id,
    );
    await this.validate(
      projectIdsOf(lines.map((l) => l.projectId)),
      null,
      trx,
      old,
    );
  }

  @OnEvent(events.manualJournals.onCreating, { suppressErrors: false })
  async onJournalCreating({ manualJournalDTO, trx }: any) {
    const lines = (manualJournalDTO?.entries || []) as any[];
    await this.validate(projectIdsOf(lines.map((l) => l.projectId)), null, trx);
  }

  @OnEvent(events.manualJournals.onEditing, { suppressErrors: false })
  async onJournalEditing({ manualJournalDTO, oldManualJournal, trx }: any) {
    const lines = (manualJournalDTO?.entries || []) as any[];
    const old = await this.oldLineProjects(
      trx,
      'manualJournalsEntries',
      'manualJournalId',
      oldManualJournal?.id,
    );
    await this.validate(
      projectIdsOf(lines.map((l) => l.projectId)),
      null,
      trx,
      old,
    );
  }

  private async oldLineProjects(
    trx: Knex.Transaction,
    table: string,
    column: string,
    id: number | undefined,
  ): Promise<number[]> {
    if (!id) return [];
    try {
      const rows = await trx(table).where(column, id).select('projectId');
      return projectIdsOf(rows.map((r: any) => r.projectId));
    } catch (e) {
      if (isMissingTableError(e)) return [];
      throw e;
    }
  }
}
