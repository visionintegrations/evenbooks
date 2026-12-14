import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ValidationPipe } from '@/common/pipes/ClassValidation.pipe';
import { SaleInvoiceApplication } from '@/modules/SaleInvoices/SaleInvoices.application';
import {
  CreateSaleInvoiceDto,
  EditSaleInvoiceDto,
} from '@/modules/SaleInvoices/dtos/SaleInvoice.dto';
import { ObDelayedTransaction } from './models/ObDelayedTransaction.model';
import {
  delayedInvoiceEntries,
  validateDelayedForInvoice,
} from './DelayedTransactions.utils';
import { pendingDelayedLinks, versionOf } from './DelayedTransactions.context';
import { TimeBillingService } from '../Time/TimeBilling.service';
import { pendingTimeLinks } from '../Time/Time.context';
import { resolveTimeInvoiceProject } from '../Time/time.utils';
import { BillableInvoicesService } from '@/modules/ob/Billables/BillableInvoices.service';

/**
 * Evenbooks B3: invoice create/edit that pulls open delayed charges/credits onto the
 * invoice. The engine's own services do the work; the link is written by
 * DelayedInvoiceLinkSubscriber inside the engine's transaction.
 */
@Injectable()
export class DelayedInvoicesService {
  private readonly pipe = new ValidationPipe();

  constructor(
    private readonly invoicesApp: SaleInvoiceApplication,
    private readonly timeBilling: TimeBillingService,

    @Inject(ObDelayedTransaction.name)
    private readonly docModel: TenantModelProxy<typeof ObDelayedTransaction>,

    private readonly billables: BillableInvoicesService,
  ) {}

  /**
   * Appends the delayed documents' lines to the body's entries, then validates the body
   * exactly as the engine's controller would.
   */
  private async buildDto<T extends object>(
    body: Record<string, any>,
    metatype: new () => T,
    invoiceId?: number,
  ): Promise<{
    dto: T;
    ids: number[];
    timeIds: number[];
    billableChargeIds: number[];
  }> {
    const { delayedTransactionIds, timeActivityIds, billableCharges, ...rest } =
      body || {};
    const ids: number[] = Array.isArray(delayedTransactionIds)
      ? delayedTransactionIds.map((x: unknown) => Number(x))
      : [];
    let entries: any[] = Array.isArray(rest.entries) ? [...rest.entries] : [];
    const lastIndex = (list: any[]) =>
      list.reduce((m, e, i) => Math.max(m, Number(e?.index) || i + 1), 0);
    // Line order: user lines, then billable time (M7.2), then billable charges (M7-3b),
    // then delayed lines last, so the delayed subscriber's "last N entries are pulled
    // lines" rule still holds.
    const timeIds: number[] = Array.isArray(timeActivityIds)
      ? timeActivityIds.map((x: unknown) => Number(x))
      : [];
    const time = await this.timeBilling.appendLines(
      timeIds,
      Number(rest.customerId),
      entries,
      invoiceId,
      rest.projectId ?? null,
    );
    entries = [...entries, ...time.appended];
    const billable = await this.billables.prepare(
      billableCharges,
      Number(rest.customerId),
      lastIndex(entries),
    );
    entries = [...entries, ...billable.entries];
    // AR3a / M7-3b: one project for the time and the charges together; billed income
    // posts under it. Time and charges from different projects are refused.
    const projectId = resolveTimeInvoiceProject(
      [...time.projectRows, ...billable.projectRows],
      rest.projectId ?? null,
    );
    if (projectId !== null) rest.projectId = projectId;
    const versions = new Map<number, number>();
    let appendedCount = 0;
    if (ids.length) {
      const docs = await this.docModel()
        .query()
        .whereIn('id', ids)
        .withGraphFetched('lines');
      validateDelayedForInvoice(docs, ids, Number(rest.customerId), invoiceId);
      const ordered = ids.map((id) => docs.find((d) => d.id === id)!);
      ordered.forEach((d) => versions.set(d.id, versionOf(d.updatedAt)));
      const start = lastIndex(entries);
      const appended = delayedInvoiceEntries(ordered, start);
      appendedCount = appended.length;
      entries = [...entries, ...appended];
    }
    const dto = (await this.pipe.transform(
      { ...rest, entries },
      { type: 'body', metatype },
    )) as T;
    if (ids.length)
      pendingDelayedLinks.set(dto, { ids, versions, appendedCount });
    if (time.pending) pendingTimeLinks.set(dto, time.pending);
    billable.attach(dto);
    return { dto, ids, timeIds, billableChargeIds: billable.ids };
  }

  public async createInvoice(body: Record<string, any>) {
    const { dto, ids, timeIds, billableChargeIds } = await this.buildDto(
      body,
      CreateSaleInvoiceDto,
    );
    const invoice = await this.invoicesApp.createSaleInvoice(
      dto as CreateSaleInvoiceDto,
    );
    return {
      id: invoice.id,
      delayedTransactionIds: ids,
      timeActivityIds: timeIds,
      billableChargeIds,
    };
  }

  public async editInvoice(invoiceId: number, body: Record<string, any>) {
    const { dto, ids, timeIds, billableChargeIds } = await this.buildDto(
      body,
      EditSaleInvoiceDto,
      invoiceId,
    );
    await this.invoicesApp.editSaleInvoice(
      invoiceId,
      dto as EditSaleInvoiceDto,
    );
    return {
      id: invoiceId,
      delayedTransactionIds: ids,
      timeActivityIds: timeIds,
      billableChargeIds,
    };
  }
}
