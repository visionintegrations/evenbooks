import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { Customer } from '@/modules/Customers/models/Customer';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ARAgingSummaryRepository } from '@/modules/FinancialStatements/modules/ARAgingSummary/ARAgingSummaryRepository';
import { ARAgingSummarySheet } from '@/modules/FinancialStatements/modules/ARAgingSummary/ARAgingSummarySheet';
import { getARAgingSummaryDefaultQuery } from '@/modules/FinancialStatements/modules/ARAgingSummary/utils';
import {
  UNASSIGNED_CONTACT_ID,
  UNASSIGNED_CONTACT_NAME,
} from '@/modules/ob/Aging/agingLedgerItems';
import { CustomerProfilesService } from './CustomerProfiles.service';
import { RollupNode, buildRollupTree } from './ObCustomers.utils';
import { RollupReportQueryDto } from './dtos/ObCustomers.dto';

/** Exposes the engine's per-customer aging amounts by customer id. */
class AgingAmountsSheet extends ARAgingSummarySheet {
  amountsFor(customerId: number): number[] {
    const current = this.getContactCurrentTotal(customerId);
    const periods = this.getContactAgingPeriods(customerId).map(
      (p) => p.total.amount,
    );
    return [current, ...periods];
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000;

type BucketNode = Omit<RollupNode, 'children'> & {
  buckets: { own: number[]; total: number[] };
  children: BucketNode[];
};

/**
 * Evenbooks A4: customer reports with sub-customers nested under their parent and
 * parent totals rolled up (QuickBooks "Total <parent>" rows). Each customer's own
 * amount is counted once, so grand totals match the engine's flat reports.
 */
@Injectable()
export class CustomerRollupReportsService {
  constructor(
    private readonly profiles: CustomerProfilesService,
    private readonly agingRepository: ARAgingSummaryRepository,

    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,

    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,

    @Inject(AccountTransaction.name)
    private readonly accountTransactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
  ) {}

  private async rollupCustomers() {
    const customers = await this.customerModel().query().orderBy('displayName');
    const parents = await this.profiles.getParentsMap();
    return customers.map((c) => ({
      id: c.id,
      displayName: c.displayName,
      parentId: parents.get(c.id) || null,
    }));
  }

  /** Customer balance summary (A/R ledger balance as of date), nested. */
  public async customerBalanceSummary(query: RollupReportQueryDto) {
    const asDate = query.asDate || moment().format('YYYY-MM-DD');
    const arAccounts = await this.accountModel()
      .query()
      .where('accountType', ACCOUNT_TYPE.ACCOUNTS_RECEIVABLE);
    const rows: any[] = await this.accountTransactionModel()
      .query()
      .whereIn(
        'accountId',
        arAccounts.map((a) => a.id),
      )
      .modify('filterDateRange', null, asDate)
      .whereNotNull('contactId')
      .groupBy('contactId')
      .select('contactId')
      .sum('debit as debit')
      .sum('credit as credit');
    const balances = new Map<number, number>(
      rows.map((r) => [r.contactId, Number(r.debit) - Number(r.credit)]),
    );
    const tree = buildRollupTree(
      await this.rollupCustomers(),
      (id) => balances.get(id) || 0,
      { noneZero: query.noneZero },
    );
    return { query: { asDate, noneZero: !!query.noneZero }, data: tree };
  }

  /** A/R aging summary using the engine's buckets, nested with roll-up totals. */
  public async receivableAgingSummary(query: RollupReportQueryDto) {
    const filter = {
      ...getARAgingSummaryDefaultQuery(),
      ...(query.asDate ? { asDate: query.asDate } : {}),
      ...(query.agingDaysBefore
        ? { agingDaysBefore: query.agingDaysBefore }
        : {}),
      ...(query.agingPeriods ? { agingPeriods: query.agingPeriods } : {}),
    } as any;
    this.agingRepository.setFilter(filter);
    await this.agingRepository.load();
    const sheet = new AgingAmountsSheet(filter, this.agingRepository, {
      baseCurrency: this.agingRepository.baseCurrency,
    } as any);

    const customers = await this.rollupCustomers();
    if (this.agingRepository.ledgerItemsByContactId[UNASSIGNED_CONTACT_ID]) {
      customers.push({
        id: UNASSIGNED_CONTACT_ID,
        displayName: UNASSIGNED_CONTACT_NAME,
        parentId: null,
      });
    }
    const amounts = new Map(
      customers.map((c) => [c.id, sheet.amountsFor(c.id)]),
    );
    const sum = (xs: number[]) => round(xs.reduce((s, x) => s + x, 0));
    const tree = buildRollupTree(customers, (id) => sum(amounts.get(id)), {
      noneZero: query.noneZero,
      // An open invoice and a credit that cancel out are both still open.
      keep: (id) => amounts.get(id).some((amount) => round(amount) !== 0),
    });

    const width = 1 + sheet.agingPeriods.length;
    const withBuckets = (node: RollupNode): BucketNode => {
      const children = node.children.map(withBuckets);
      const own = (amounts.get(node.id) || []).map(round);
      const total = Array.from({ length: width }, (_, i) =>
        round(
          (own[i] || 0) + children.reduce((s, c) => s + c.buckets.total[i], 0),
        ),
      );
      return { ...node, buckets: { own, total }, children };
    };
    const nodes = tree.nodes.map(withBuckets);
    const totals = Array.from({ length: width }, (_, i) =>
      round(nodes.reduce((s, n) => s + n.buckets.total[i], 0)),
    );
    return {
      query: {
        asDate: filter.asDate,
        agingDaysBefore: filter.agingDaysBefore,
        agingPeriods: filter.agingPeriods,
        noneZero: !!query.noneZero,
      },
      columns: [
        { key: 'current', label: 'Current' },
        ...sheet.agingPeriods.map((p) => ({
          key: `${p.beforeDays}-${p.toDays ?? 'over'}`,
          label: p.toDays
            ? `${p.beforeDays} - ${p.toDays}`
            : `${p.beforeDays} and over`,
        })),
      ],
      data: { nodes, buckets: totals, total: tree.total },
    };
  }
}
