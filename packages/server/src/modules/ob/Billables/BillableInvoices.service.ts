import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Customer } from '@/modules/Customers/models/Customer';
import { ProjectTagged } from '@/modules/ob/Time/time.utils';
import { BillableChargesService } from './BillableCharges.service';
import { BillableSettingsService } from './BillableSettings.service';
import {
  BillableError,
  billableError,
  chargeInvoiceEntries,
  fromMilli,
  markupMilli,
  chargeMarkupPercent,
  toMilli,
} from './Billables.utils';

/**
 * Evenbooks M7-3b: the charges an invoice create/edit is pulling in. Keyed by the invoice
 * DTO object, which the engine passes unchanged to its creating/created/editing/edited events.
 */
export interface PendingBillableCharge {
  id: number;
  version: number;
  costMilli: number;
  markupPercent: number;
  markupMilli: number;
  lineIndex: number;
  markupLineIndex: number | null;
}
export interface PendingBillableLink {
  charges: PendingBillableCharge[];
  /** Invoice entry indexes appended for these charges. */
  lineIndexes: number[];
}
export const pendingBillableLinks = new WeakMap<object, PendingBillableLink>();

export const versionOf = (v: Date | string | null | undefined) =>
  v ? new Date(v).getTime() : 0;

export interface BillableChargeRequest {
  id: number;
  markupPercent?: number | string | null;
}

/** Evenbooks M7-3b: builds the invoice lines for picked billable charges (used by the B3 wrapper). */
@Injectable()
export class BillableInvoicesService {
  constructor(
    private readonly charges: BillableChargesService,
    private readonly settings: BillableSettingsService,
    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,
  ) {}

  /** Checks the picked charges and returns the entries to append and a hook to tag the DTO. */
  public async prepare(
    raw: unknown,
    customerId: number,
    startIndex: number,
  ): Promise<{
    entries: any[];
    ids: number[];
    /** The picked charges' projects, for the invoice-wide project check with time. */
    projectRows: ProjectTagged[];
    attach: (dto: object) => void;
  }> {
    const none = {
      entries: [],
      ids: [],
      projectRows: [],
      attach: () => undefined,
    };
    if (raw == null) return none;
    if (!Array.isArray(raw)) {
      throw billableError(BillableError.BILLABLE_CHARGE_NOT_FOUND);
    }
    if (!raw.length) return none;
    const reqs: BillableChargeRequest[] = raw.map((r: any) => ({
      id: Number(r?.id ?? r),
      markupPercent: r?.markupPercent ?? r?.markup_percent,
    }));
    const ids = reqs.map((r) => r.id);
    if (ids.some((id) => !Number.isInteger(id) || id <= 0)) {
      throw billableError(BillableError.BILLABLE_CHARGE_NOT_FOUND);
    }
    if (new Set(ids).size !== ids.length || ids.length > 200) {
      throw billableError(BillableError.BILLABLE_CHARGE_NOT_OPEN, {
        reason: 'duplicate',
      });
    }
    const settings = await this.settings.getSettings();
    if (!settings.enabled) throw billableError(BillableError.BILLABLE_DISABLED);
    if (!settings.incomeAccountId) {
      throw billableError(BillableError.BILLABLE_ACCOUNT_INVALID);
    }
    const rows = await this.charges.charges().query().whereIn('id', ids);
    // M7-3d-c: trip lines credit the mileage income account (default: the billable one).
    const tripIncomeAccountId = rows.some((c) => c.sourceType === 'trip')
      ? await this.settings.tripIncomeAccountId()
      : null;
    const customer = await this.customerModel().query().findById(customerId);
    const defaultPct = Math.round(settings.defaultMarkupPercent * 1000);
    const picked = reqs.map((r) => {
      const c = rows.find((x) => x.id === r.id);
      if (!c)
        throw billableError(BillableError.BILLABLE_CHARGE_NOT_FOUND, {
          id: r.id,
        });
      if (c.sourceType === 'time') {
        throw billableError(BillableError.BILLABLE_TIME_CHARGE, { id: c.id });
      }
      if (c.status !== 'unbilled') {
        throw billableError(BillableError.BILLABLE_CHARGE_NOT_OPEN, {
          id: c.id,
        });
      }
      if (Number(c.customerId) !== Number(customerId)) {
        throw billableError(BillableError.BILLABLE_CUSTOMER_MISMATCH, {
          id: c.id,
        });
      }
      if (customer && customer.currencyCode !== c.currencyCode) {
        throw billableError(BillableError.BILLABLE_CURRENCY_MISMATCH, {
          id: c.id,
        });
      }
      const pct = chargeMarkupPercent(
        c.sourceType,
        r.markupPercent,
        defaultPct,
      );
      const costMilli = toMilli(c.costAmount);
      return { c, pct, costMilli, markup: markupMilli(costMilli, pct) };
    });
    const { entries, links } = chargeInvoiceEntries(
      picked.map((p) => ({
        id: p.c.id,
        description: p.c.description,
        costMilli: p.costMilli,
        markup: p.markup,
        incomeAccountId: p.c.sourceType === 'trip' ? tripIncomeAccountId : null,
      })),
      startIndex,
      {
        incomeAccountId: settings.incomeAccountId,
        markupAccountId: settings.markupAccountId ?? settings.incomeAccountId,
      },
    );
    const pending: PendingBillableLink = {
      charges: picked.map((p, i) => ({
        id: p.c.id,
        version: versionOf(p.c.updatedAt),
        costMilli: p.costMilli,
        markupPercent: fromMilli(p.pct),
        markupMilli: p.markup,
        lineIndex: links[i].lineIndex,
        markupLineIndex: links[i].markupLineIndex,
      })),
      lineIndexes: entries.map((e) => e.index),
    };
    return {
      entries,
      ids,
      projectRows: picked.map((p) => ({
        id: p.c.id,
        projectId: p.c.projectId ?? null,
      })),
      attach: (dto: object) => pendingBillableLinks.set(dto, pending),
    };
  }
}
