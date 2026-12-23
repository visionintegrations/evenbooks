import { Inject, Injectable, Logger } from '@nestjs/common';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { OPENING_JOURNAL_EXTERNAL_ID } from '../Migration/Migration.constants';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { BillsApplication } from '@/modules/Bills/Bills.application';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { CreateBillDto, EditBillDto } from '@/modules/Bills/dtos/Bill.dto';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { BillApprovalsService } from './BillApprovals.service';
import { runWithBillApprovalBypass } from './BillApprovals.context';
import { BILL_APPROVAL_ERRORS } from './BillApprovals.rules';

const isApprovalRequired = (e: unknown) =>
  e instanceof ServiceError && e.errorType === BILL_APPROVAL_ERRORS.REQUIRED;

const day = (v: unknown) => (v ? moment(v as any).format('YYYY-MM-DD') : null);

/**
 * Evenbooks M7.4b: how the M1 QuickBooks import (`source` qbo / qbo-*) saves bills under bill
 * approval (Decision 1, narrowed by the security review):
 * - the bypass applies only to bills the import CREATES, only when the importing user may change the
 *   approval settings (Preferences.Mutate, the ability PUT /ob/bill-approvals/settings needs, or full
 *   admin: they could switch approvals off anyway, so the bypass gives them nothing new; the Approve
 *   bills ability alone is NOT enough), and only for bills dated on or before the company's
 *   STORED conversion date (the M2 opening-balance journal, as TieOutService.conversionDate reads
 *   it); no stored conversion date means no bypass. Nothing the client sends sets the cutoff;
 * - otherwise the bill goes through normal approval: it is saved as a draft and submitted (pending),
 *   never refused;
 * - edits of existing bills never bypass.
 */
@Injectable()
export class ImportedBillsService {
  private readonly logger = new Logger(ImportedBillsService.name);

  constructor(
    private readonly bills: BillsApplication,
    private readonly approvals: BillApprovalsService,
    private readonly authorizationGuard: AuthorizationGuard,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  /** The stored M2 conversion date: the EARLIEST qbo* opening-balance journal date, or null. */
  async storedConversionDate(): Promise<string | null> {
    try {
      const rows = await this.tenantKnex()('obExternalIds')
        .where({
          entityType: 'manual_journal',
          externalId: OPENING_JOURNAL_EXTERNAL_ID,
        })
        .where('source', 'like', 'qbo%')
        .whereNotNull('entityId')
        .select('entityId');
      if (!rows.length) return null;
      const journal = await this.tenantKnex()('manualJournals')
        .whereIn(
          'id',
          rows.map((r: { entityId: number }) => r.entityId),
        )
        .orderBy('date', 'asc')
        .first('date');
      return day(journal?.date);
    } catch (e) {
      // Fail closed (no conversion date, so no bypass), but leave a trace of why.
      this.logger.warn(
        `stored conversion date lookup failed: ${(e as Error)?.message ?? e}`,
      );
      return null;
    }
  }

  async mayBypass(billDate: unknown) {
    const date = day(billDate);
    const cutoff = await this.storedConversionDate();
    // A stored date in the future is not a conversion date: no bypass.
    if (!cutoff || cutoff > moment().format('YYYY-MM-DD')) return false;
    if (!date || date > cutoff) return false;
    try {
      const ability = await this.authorizationGuard.getAbilityForUser();
      return !!ability?.can(
        PreferencesAction.ManageAccountingSettings,
        AbilitySubject.Preferences,
      );
    } catch (e) {
      this.logger.warn(`ability lookup failed: ${(e as Error).message}`);
      return false;
    }
  }

  async create(dto: CreateBillDto, ctx: { source: string }) {
    if (await this.mayBypass(dto.billDate)) {
      return runWithBillApprovalBypass(`Imported from ${ctx.source}`, () =>
        this.bills.createBill(dto),
      );
    }
    try {
      return await this.bills.createBill(dto);
    } catch (e) {
      if (!isApprovalRequired(e)) throw e;
      const bill = await this.bills.createBill({
        ...dto,
        open: false,
      } as CreateBillDto);
      await this.approvals.submit(bill.id);
      return bill;
    }
  }

  async edit(id: number, dto: EditBillDto) {
    try {
      return await this.bills.editBill(id, dto);
    } catch (e) {
      if (!isApprovalRequired(e)) throw e;
      // A draft that needs approval is saved as a draft and (re)submitted; an open bill that
      // needs re-approval stays refused (it can't be un-posted).
      const bill = await this.bills.editBill(id, {
        ...dto,
        open: false,
      } as EditBillDto);
      if (!bill.openedAt) await this.approvals.submit(id);
      return bill;
    }
  }
}
