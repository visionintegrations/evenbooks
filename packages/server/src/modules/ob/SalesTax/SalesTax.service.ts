import { Inject, Injectable, Optional } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { TaxPayableAccount } from '@/modules/Accounts/Accounts.constants';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { TaxRateModel } from '@/modules/TaxRates/models/TaxRate.model';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import {
  ObTaxAgency,
  ObTaxFiling,
  ObTaxPayment,
  ObTaxRateAgency,
  ObTaxRateComponent,
} from './models/ObSalesTax.models';
import {
  FilingPeriod,
  LiabilityInput,
  RateComponent,
  SalesTaxError,
  TaxDocType,
  TAX_ADJUSTMENT_REFERENCE,
  TAX_PAYMENT_REFERENCE,
  PURCHASE_TAX_REFERENCES,
  aggregateLiability,
  buildTaxPaymentEntries,
  combinedRateValue,
  fromMilli,
  boundedPeriods,
  periodFromStart,
  reverseEntries,
  taxError,
  toMilli,
  validateStartDate,
  ymd,
} from './SalesTax.utils';
import { PrimaryDimensionsService } from '../PrimaryDimensions/PrimaryDimensions.service';
import {
  AssignRateAgencyDto,
  CreateCombinedRateDto,
  CreateTaxAdjustmentDto,
  CreateTaxAgencyDto,
  CreateTaxPaymentDto,
  EditCombinedRateDto,
  EditTaxAgencyDto,
  GetTaxPaymentsQueryDto,
  LiabilityQueryDto,
  PeriodsQueryDto,
  VoidTaxPaymentDto,
} from './dtos/SalesTax.dto';

const ADJUSTMENT_ACCOUNT_TYPES = [
  ACCOUNT_TYPE.INCOME,
  ACCOUNT_TYPE.OTHER_INCOME,
  ACCOUNT_TYPE.EXPENSE,
  ACCOUNT_TYPE.OTHER_EXPENSE,
  ACCOUNT_TYPE.COST_OF_GOODS_SOLD,
];
const TAX_DOC_REFERENCES = [TAX_PAYMENT_REFERENCE, TAX_ADJUSTMENT_REFERENCE];
const today = () => moment().format('YYYY-MM-DD');
const isDuplicateKey = (e: any) =>
  (e?.nativeError?.code || e?.code) === 'ER_DUP_ENTRY';

type Basis = 'accrual' | 'cash';

/** Rates, agencies and mappings loaded once per report. */
interface TaxContext {
  agencies: ObTaxAgency[];
  rates: TaxRateModel[];
  rateAgency: Record<number, number>;
  components: Record<number, RateComponent[]>;
  taxPayableIds: number[];
}

/**
 * Evenbooks C2: sales tax agencies, combined rates, liability report, filing periods,
 * tax payments and adjustments. See docs/evenbooks/design/c2-sales-tax.md.
 */
@Injectable()
export class SalesTaxService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly tenancyContext: TenancyContext,
    private readonly ledgerStorage: LedgerStorageService,
    private readonly lockingGuard: TransactionsLockingGuard,

    @Inject(ObTaxAgency.name)
    private readonly agencyModel: TenantModelProxy<typeof ObTaxAgency>,
    @Inject(ObTaxRateAgency.name)
    private readonly rateAgencyModel: TenantModelProxy<typeof ObTaxRateAgency>,
    @Inject(ObTaxRateComponent.name)
    private readonly componentModel: TenantModelProxy<
      typeof ObTaxRateComponent
    >,
    @Inject(ObTaxFiling.name)
    private readonly filingModel: TenantModelProxy<typeof ObTaxFiling>,
    @Inject(ObTaxPayment.name)
    private readonly paymentModel: TenantModelProxy<typeof ObTaxPayment>,
    @Inject(TaxRateModel.name)
    private readonly taxRateModel: TenantModelProxy<typeof TaxRateModel>,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(AccountTransaction.name)
    private readonly transactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,

    @Optional()
    private readonly primaryDimensions?: PrimaryDimensionsService,
  ) {}

  // ------------------------------------------------------------------ agencies

  public async getAgencies() {
    const agencies = await this.agencyModel().query().orderBy('name');
    const maps = await this.rateAgencyModel().query();
    return {
      agencies: agencies.map((a) => ({
        ...a,
        rateIds: maps
          .filter((m) => m.agencyId === a.id)
          .map((m) => m.taxRateId),
      })),
    };
  }

  public async getAgency(id: number, trx?: Knex.Transaction) {
    const agency = await this.findAgency(id, trx);
    const maps = await this.rateAgencyModel().query(trx).where('agency_id', id);
    const rates = maps.length
      ? await this.taxRateModel()
          .query(trx)
          .whereIn(
            'id',
            maps.map((m) => m.taxRateId),
          )
      : [];
    return {
      ...agency,
      rates: rates.map((r) => ({
        taxRateId: r.id,
        name: r.name,
        code: r.code,
        rate: Number(r.rate),
      })),
    };
  }

  private async findAgency(id: number, trx?: Knex.Transaction) {
    const agency = await this.agencyModel().query(trx).findById(id);
    if (!agency) throw taxError(SalesTaxError.TAX_AGENCY_NOT_FOUND);
    return agency;
  }

  public async createAgency(dto: CreateTaxAgencyDto) {
    const startDate = validateStartDate(
      dto.startDate || moment().startOf('year').format('YYYY-MM-DD'),
    );
    try {
      return await this.uow.withTransaction(async (trx) => {
        await this.assertNameFree(dto.name, null, trx);
        const liability = await this.ensureTaxPayableAccount(trx);
        const agency = await this.agencyModel()
          .query(trx)
          .insertAndFetch({
            name: dto.name.trim(),
            filingFrequency: dto.filingFrequency,
            startDate,
            reportingMethod: dto.reportingMethod || 'accrual',
            registrationNumber: dto.registrationNumber ?? null,
            liabilityAccountId: liability.id,
            active: true,
          } as any);
        return this.getAgency(agency.id, trx);
      });
    } catch (e) {
      if (isDuplicateKey(e))
        throw taxError(SalesTaxError.TAX_AGENCY_NAME_EXISTS);
      throw e;
    }
  }

  public async editAgency(id: number, dto: EditTaxAgencyDto) {
    try {
      return await this.uow.withTransaction(async (trx) => {
        // Row lock: the activity / filed checks below must not race file or adjust.
        const agency = await this.lockAgency(id, trx);
        await this.assertNameFree(dto.name, id, trx);
        const startDate = dto.startDate
          ? validateStartDate(dto.startDate)
          : ymd(agency.startDate);
        const periodsChanged =
          dto.filingFrequency !== agency.filingFrequency ||
          startDate !== ymd(agency.startDate);
        if (periodsChanged && (await this.agencyHasActivity(id, trx))) {
          throw taxError(SalesTaxError.TAX_AGENCY_PERIODS_IN_USE);
        }
        const methodChanged =
          !!dto.reportingMethod &&
          dto.reportingMethod !== agency.reportingMethod;
        if (methodChanged && (await this.hasActiveFiling(id, trx))) {
          // Switching cash/accrual would silently recompute filed periods.
          throw taxError(SalesTaxError.TAX_AGENCY_METHOD_LOCKED);
        }
        await this.agencyModel()
          .query(trx)
          .findById(id)
          .patch({
            name: dto.name.trim(),
            filingFrequency: dto.filingFrequency,
            startDate,
            reportingMethod: dto.reportingMethod || agency.reportingMethod,
            registrationNumber:
              dto.registrationNumber === undefined
                ? agency.registrationNumber
                : dto.registrationNumber,
            active: dto.active === undefined ? agency.active : dto.active,
          } as any);
        return this.getAgency(id, trx);
      });
    } catch (e) {
      if (isDuplicateKey(e))
        throw taxError(SalesTaxError.TAX_AGENCY_NAME_EXISTS);
      throw e;
    }
  }

  private async assertNameFree(
    name: string,
    exceptId: number | null,
    trx: Knex.Transaction,
  ) {
    const clash = await this.agencyModel()
      .query(trx)
      .where('name', name.trim())
      .onBuild((q) => {
        if (exceptId) q.whereNot('id', exceptId);
      })
      .first();
    if (clash) throw taxError(SalesTaxError.TAX_AGENCY_NAME_EXISTS);
  }

  private async hasActiveFiling(id: number, trx: Knex.Transaction) {
    const filing = await this.filingModel()
      .query(trx)
      .modify('active')
      .where('agency_id', id)
      .first();
    return Boolean(filing);
  }

  /**
   * Row lock on the agency: serializes filing, unfiling, adjusting and voiding for one
   * agency so a filing snapshot never misses a concurrent adjustment.
   */
  private async lockAgency(id: number, trx: Knex.Transaction) {
    const agency = await this.agencyModel().query(trx).findById(id).forUpdate();
    if (!agency) throw taxError(SalesTaxError.TAX_AGENCY_NOT_FOUND);
    return agency;
  }

  private async agencyHasActivity(id: number, trx: Knex.Transaction) {
    const filing = await this.hasActiveFiling(id, trx);
    const doc = await this.paymentModel()
      .query(trx)
      .where('agency_id', id)
      .whereNull('voided_at')
      .first();
    return Boolean(filing || doc);
  }

  /** The engine's Sales Tax Payable account (slug `tax-payable`), created if missing. */
  private async ensureTaxPayableAccount(trx: Knex.Transaction) {
    const bySlug = await this.accountModel()
      .query(trx)
      .findOne({ slug: TaxPayableAccount.slug });
    if (bySlug) return bySlug;
    const meta = await this.tenancyContext.getTenantMetadata();
    return this.accountModel()
      .query(trx)
      .insertAndFetch({
        ...TaxPayableAccount,
        currencyCode: meta?.baseCurrency,
      } as any);
  }

  // --------------------------------------------------------------------- rates

  public async getRates() {
    const ctx = await this.loadContext();
    const agencyName = Object.fromEntries(
      ctx.agencies.map((a) => [a.id, a.name]),
    );
    const byId = Object.fromEntries(ctx.rates.map((r) => [r.id, r]));
    return {
      rates: ctx.rates.map((r) => {
        const comps = ctx.components[r.id];
        const agencyId = ctx.rateAgency[r.id] ?? null;
        return {
          taxRateId: r.id,
          name: r.name,
          code: r.code,
          rate: Number(r.rate),
          active: Boolean(r.active),
          isCombined: Boolean(comps),
          agencyId: comps ? null : agencyId,
          agencyName: comps ? null : (agencyName[agencyId] ?? null),
          components: comps
            ? comps.map((c) => ({
                taxRateId: c.taxRateId,
                name: byId[c.taxRateId]?.name ?? null,
                rate: Number(c.rate),
                agencyId: ctx.rateAgency[c.taxRateId] ?? null,
                agencyName: agencyName[ctx.rateAgency[c.taxRateId]] ?? null,
              }))
            : [],
        };
      }),
    };
  }

  public assignRateAgency(taxRateId: number, dto: AssignRateAgencyDto) {
    return this.uow.withTransaction(async (trx) => {
      const rate = await this.taxRateModel().query(trx).findById(taxRateId);
      if (!rate) throw taxError(SalesTaxError.TAX_RATE_NOT_FOUND);
      const asCombined = await this.componentModel()
        .query(trx)
        .where('combined_tax_rate_id', taxRateId)
        .first();
      if (asCombined) throw taxError(SalesTaxError.TAX_RATE_IS_COMBINED);
      const asComponent = await this.componentModel()
        .query(trx)
        .where('component_tax_rate_id', taxRateId)
        .first();
      const current = await this.rateAgencyModel()
        .query(trx)
        .findOne({ tax_rate_id: taxRateId });
      const agencyId = dto.agencyId ?? null;
      if (agencyId === null && asComponent) {
        throw taxError(SalesTaxError.COMPONENT_RATE_IN_COMBINED);
      }
      if (agencyId !== null) await this.findAgency(agencyId, trx);
      if (current && current.agencyId !== agencyId) {
        // History would move to another agency.
        if (await this.rateHasTransactions(taxRateId, trx)) {
          throw taxError(SalesTaxError.TAX_RATE_IN_USE);
        }
      }
      if (current && agencyId === null) {
        await this.rateAgencyModel().query(trx).deleteById(current.id);
      } else if (current) {
        await this.rateAgencyModel()
          .query(trx)
          .findById(current.id)
          .patch({ agencyId } as any);
      } else if (agencyId !== null) {
        await this.rateAgencyModel()
          .query(trx)
          .insert({ taxRateId, agencyId } as any);
      }
      return { taxRateId, agencyId };
    });
  }

  /** GL rows on the rate itself or on a combined rate that includes it. */
  private async rateHasTransactions(taxRateId: number, trx: Knex.Transaction) {
    const combined = await this.componentModel()
      .query(trx)
      .where('component_tax_rate_id', taxRateId);
    const ids = [taxRateId, ...combined.map((c) => c.combinedTaxRateId)];
    const row = await this.transactionModel()
      .query(trx)
      .whereIn('tax_rate_id', ids)
      .first();
    return Boolean(row);
  }

  // ------------------------------------------------------------ combined rates

  public async getCombinedRates() {
    const { rates } = await this.getRates();
    return { combinedRates: rates.filter((r) => r.isCombined) };
  }

  public async getCombinedRate(id: number) {
    const { rates } = await this.getRates();
    const rate = rates.find((r) => r.taxRateId === id && r.isCombined);
    if (!rate) throw taxError(SalesTaxError.COMBINED_RATE_NOT_FOUND);
    return rate;
  }

  public async createCombinedRate(dto: CreateCombinedRateDto) {
    const id = await this.uow.withTransaction(async (trx) => {
      await this.assertCodeFree(dto.code, null, trx);
      const components = await this.loadComponents(dto.componentIds, trx);
      const rate = await this.taxRateModel()
        .query(trx)
        .insertAndFetch({
          name: dto.name,
          code: dto.code,
          description: dto.description ?? null,
          rate: combinedRateValue(components),
          active: true,
        } as any);
      await this.insertComponents(rate.id, components, trx);
      return rate.id;
    });
    return this.getCombinedRate(id);
  }

  public async editCombinedRate(id: number, dto: EditCombinedRateDto) {
    await this.uow.withTransaction(async (trx) => {
      const existing = await this.componentModel()
        .query(trx)
        .where('combined_tax_rate_id', id);
      const rate = await this.taxRateModel().query(trx).findById(id);
      if (!rate || existing.length === 0) {
        throw taxError(SalesTaxError.COMBINED_RATE_NOT_FOUND);
      }
      if (dto.code !== undefined) await this.assertCodeFree(dto.code, id, trx);
      const patch: Record<string, unknown> = {};
      if (dto.name !== undefined) patch.name = dto.name;
      if (dto.code !== undefined) patch.code = dto.code;
      if (dto.description !== undefined) patch.description = dto.description;

      const current = existing
        .sort((a, b) => a.index - b.index)
        .map((c) => c.componentTaxRateId);
      const changed =
        dto.componentIds &&
        (dto.componentIds.length !== current.length ||
          dto.componentIds.some((c, i) => c !== current[i]));
      if (changed) {
        // History would be re-split among the new components.
        const used = await this.transactionModel()
          .query(trx)
          .where('tax_rate_id', id)
          .first();
        if (used) throw taxError(SalesTaxError.COMBINED_RATE_IN_USE);
        const components = await this.loadComponents(dto.componentIds, trx);
        await this.componentModel()
          .query(trx)
          .where('combined_tax_rate_id', id)
          .delete();
        await this.insertComponents(id, components, trx);
        patch.rate = combinedRateValue(components);
      }
      if (Object.keys(patch).length) {
        await this.taxRateModel()
          .query(trx)
          .findById(id)
          .patch(patch as any);
      }
    });
    return this.getCombinedRate(id);
  }

  private async assertCodeFree(
    code: string,
    exceptId: number | null,
    trx: Knex.Transaction,
  ) {
    const clash = await this.taxRateModel()
      .query(trx)
      .where('code', code)
      .onBuild((q) => {
        if (exceptId) q.whereNot('id', exceptId);
      })
      .first();
    if (clash) {
      throw taxError(SalesTaxError.COMBINED_RATE_COMPONENTS_INVALID, {
        field: 'code',
        reason: 'TAX_CODE_NOT_UNIQUE',
      });
    }
  }

  private async loadComponents(ids: number[], trx: Knex.Transaction) {
    const unique = [...new Set(ids || [])];
    if (unique.length < 2 || unique.length !== (ids || []).length) {
      throw taxError(SalesTaxError.COMBINED_RATE_COMPONENTS_INVALID);
    }
    const rates = await this.taxRateModel().query(trx).whereIn('id', unique);
    const nested = await this.componentModel()
      .query(trx)
      .whereIn('combined_tax_rate_id', unique)
      .first();
    if (rates.length !== unique.length || nested) {
      throw taxError(SalesTaxError.COMBINED_RATE_COMPONENTS_INVALID);
    }
    const maps = await this.rateAgencyModel()
      .query(trx)
      .whereIn('tax_rate_id', unique);
    if (maps.length !== unique.length) {
      throw taxError(SalesTaxError.COMPONENT_AGENCY_REQUIRED);
    }
    const byId = Object.fromEntries(rates.map((r) => [r.id, r]));
    return unique.map((id) => ({
      taxRateId: id,
      rate: Number(byId[id].rate),
    }));
  }

  private async insertComponents(
    combinedId: number,
    components: RateComponent[],
    trx: Knex.Transaction,
  ) {
    for (const [i, c] of components.entries()) {
      await this.componentModel()
        .query(trx)
        .insert({
          combinedTaxRateId: combinedId,
          componentTaxRateId: c.taxRateId,
          rate: c.rate,
          index: i + 1,
        } as any);
    }
  }

  // ---------------------------------------------------------- liability report

  private async loadContext(trx?: Knex.Transaction): Promise<TaxContext> {
    const [agencies, rates, maps, comps, accounts] = await Promise.all([
      this.agencyModel().query(trx).orderBy('name'),
      this.taxRateModel().query(trx).orderBy('name'),
      this.rateAgencyModel().query(trx),
      this.componentModel().query(trx).orderBy('index'),
      this.accountModel()
        .query(trx)
        .where('account_type', ACCOUNT_TYPE.TAX_PAYABLE),
    ]);
    const components: Record<number, RateComponent[]> = {};
    for (const c of comps) {
      (components[c.combinedTaxRateId] ||= []).push({
        taxRateId: c.componentTaxRateId,
        rate: Number(c.rate),
      });
    }
    return {
      agencies,
      rates,
      rateAgency: Object.fromEntries(
        maps.map((m) => [m.taxRateId, m.agencyId]),
      ),
      components,
      taxPayableIds: accounts.map((a) => a.id),
    };
  }

  private async liabilityFor(
    ctx: TaxContext,
    q: {
      fromDate?: string | null;
      toDate?: string | null;
      basis: Basis;
      agencyId?: number | null;
    },
    trx?: Knex.Transaction,
  ) {
    const ids = ctx.taxPayableIds.length ? ctx.taxPayableIds : [0];
    const glRows = await this.transactionModel()
      .query(trx)
      .whereIn('account_id', ids)
      .where((b) =>
        b
          .whereNotIn('reference_type', [
            ...TAX_DOC_REFERENCES,
            ...PURCHASE_TAX_REFERENCES,
          ])
          .orWhereNull('reference_type'),
      )
      .modify('filterDateRange', q.fromDate || null, q.toDate || null)
      .modify('filterByBasis', q.basis)
      .groupBy('tax_rate_id')
      .select('tax_rate_id')
      .sum('credit as credit')
      .sum('debit as debit');
    const docs = await this.paymentModel()
      .query(trx)
      .whereNull('voided_at')
      .onBuild((b) => {
        if (q.fromDate) b.where('period_start', '>=', ymd(q.fromDate));
        if (q.toDate) b.where('period_start', '<=', ymd(q.toDate));
        if (q.agencyId) b.where('agency_id', q.agencyId);
      });
    const input: LiabilityInput = {
      agencies: ctx.agencies.map((a) => ({ id: a.id, name: a.name })),
      rates: Object.fromEntries(
        ctx.rates.map((r) => [r.id, { name: r.name, rate: r.rate }]),
      ),
      rateAgency: ctx.rateAgency,
      components: ctx.components,
      glRows: (glRows as any[]).map((r) => ({
        taxRateId: r.taxRateId ?? null,
        credit: r.credit,
        debit: r.debit,
      })),
      docs: docs.map((d) => ({
        agencyId: d.agencyId,
        type: d.type,
        amount: d.amount,
      })),
      agencyId: q.agencyId ?? null,
    };
    return aggregateLiability(input);
  }

  /**
   * The Sales Tax Payable ledger balance (credit - debit) over the date range; with
   * `purchaseOnly`, just the rows posted by purchase documents.
   */
  private async ledgerBalance(
    ctx: TaxContext,
    q: { fromDate?: string | null; toDate?: string | null; basis: Basis },
    trx?: Knex.Transaction,
    purchaseOnly = false,
  ) {
    const ids = ctx.taxPayableIds.length ? ctx.taxPayableIds : [0];
    const row: any = await this.transactionModel()
      .query(trx)
      .whereIn('account_id', ids)
      .onBuild((b) => {
        if (purchaseOnly) b.whereIn('reference_type', PURCHASE_TAX_REFERENCES);
      })
      .modify('filterDateRange', q.fromDate || null, q.toDate || null)
      .modify('filterByBasis', q.basis)
      .sum('credit as credit')
      .sum('debit as debit')
      .first();
    return fromMilli(toMilli(row?.credit) - toMilli(row?.debit));
  }

  /**
   * Sales tax liability report: `GET /ob/sales-tax/liability`.
   * See the design note for the response shape.
   */
  public async getLiability(query: LiabilityQueryDto = {}) {
    if (query.agencyId) await this.findAgency(query.agencyId);
    const ctx = await this.loadContext();
    const basis: Basis = query.basis === 'cash' ? 'cash' : 'accrual';
    const q = {
      fromDate: query.fromDate ? ymd(query.fromDate) : null,
      toDate: query.toDate ? ymd(query.toDate) : null,
      basis,
      agencyId: query.agencyId ?? null,
    };
    const result = await this.liabilityFor(ctx, q);
    return {
      fromDate: q.fromDate,
      toDate: q.toDate,
      basis,
      agencyId: q.agencyId,
      ...result,
      // Tax on bills and vendor credits (debits to Sales Tax Payable): not netted
      // against what agencies are owed. totals.owed + purchase_tax == ledger_balance.
      purchaseTax: q.agencyId
        ? null
        : await this.ledgerBalance(ctx, q, undefined, true),
      ledgerBalance: q.agencyId ? null : await this.ledgerBalance(ctx, q),
    };
  }

  // ------------------------------------------------------------ filing periods

  public async getPeriods(agencyId: number, query: PeriodsQueryDto = {}) {
    const agency = await this.findAgency(agencyId);
    const ctx = await this.loadContext();
    // Bounded: toDate at most one period past today, the most recent 120 periods.
    const { periods, truncated } = boundedPeriods(
      agency.startDate,
      agency.filingFrequency,
      { fromDate: query.fromDate, toDate: query.toDate, today: today() },
    );
    const filings = await this.filingModel()
      .query()
      .modify('active')
      .where('agency_id', agencyId);
    const filed = new Map(filings.map((f) => [ymd(f.periodStart), f]));
    const out = [];
    for (const p of periods) {
      const amounts = await this.periodAmounts(ctx, agency, p);
      const filing = filed.get(p.periodStart);
      out.push({
        ...p,
        status: filing ? 'filed' : 'open',
        filedAt: filing?.filedAt ?? null,
        ...amounts,
        filedAmounts: filing
          ? {
              collected: Number(filing.collected),
              adjusted: Number(filing.adjusted),
              paid: Number(filing.paid),
              owed: Number(filing.owed),
            }
          : null,
      });
    }
    return {
      agencyId,
      agencyName: agency.name,
      filingFrequency: agency.filingFrequency,
      basis: agency.reportingMethod,
      periods: out,
      // True when older periods were left out (see MAX_LISTED_PERIODS); narrow fromDate/toDate.
      truncated,
    };
  }

  private async periodAmounts(
    ctx: TaxContext,
    agency: ObTaxAgency,
    p: FilingPeriod,
    trx?: Knex.Transaction,
  ) {
    const r = await this.liabilityFor(
      ctx,
      {
        fromDate: p.periodStart,
        toDate: p.periodEnd,
        basis: agency.reportingMethod === 'cash' ? 'cash' : 'accrual',
        agencyId: agency.id,
      },
      trx,
    );
    const a = r.agencies[0];
    return {
      collected: a?.collected ?? 0,
      adjusted: a?.adjusted ?? 0,
      paid: a?.paid ?? 0,
      owed: a?.owed ?? 0,
    };
  }

  public fileReturn(agencyId: number, periodStart: string) {
    return this.uow.withTransaction(async (trx) => {
      const agency = await this.lockAgency(agencyId, trx);
      const period = this.resolvePeriod(agency, periodStart);
      await this.fileInTransaction(agency, period, trx);
      return this.filingModel()
        .query(trx)
        .modify('active')
        .findOne({ agency_id: agencyId, period_start: period.periodStart });
    });
  }

  private async fileInTransaction(
    agency: ObTaxAgency,
    period: FilingPeriod,
    trx: Knex.Transaction,
  ) {
    // The caller holds the agency row lock, so this check cannot race another filing;
    // the active-filing unique key (see the migration) is the DB-level backstop.
    if (await this.isFiled(agency.id, period.periodStart, trx)) {
      throw taxError(SalesTaxError.TAX_PERIOD_FILED);
    }
    const ctx = await this.loadContext(trx);
    const amounts = await this.periodAmounts(ctx, agency, period, trx);
    try {
      await this.filingModel()
        .query(trx)
        .insert({
          agencyId: agency.id,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          filedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
          filedBy: this.cls.get('userId') ?? null,
          ...amounts,
        } as any);
    } catch (e) {
      if (isDuplicateKey(e)) throw taxError(SalesTaxError.TAX_PERIOD_FILED);
      throw e;
    }
  }

  public unfileReturn(agencyId: number, periodStart: string) {
    return this.uow.withTransaction(async (trx) => {
      const agency = await this.lockAgency(agencyId, trx);
      const period = periodFromStart(
        agency.startDate,
        agency.filingFrequency,
        periodStart,
      );
      // Keep the filing and its snapshot for the audit trail; mark it unfiled.
      const unfiled = await this.filingModel()
        .query(trx)
        .modify('active')
        .where({ agency_id: agencyId, period_start: period.periodStart })
        .patch({
          unfiledAt: moment().format('YYYY-MM-DD HH:mm:ss'),
          unfiledBy: this.cls.get('userId') ?? null,
        } as any);
      if (!unfiled) throw taxError(SalesTaxError.TAX_PERIOD_NOT_FILED);
      return { agencyId, ...period, status: 'open' };
    });
  }

  /** A period of the agency that has started (today or earlier). */
  private resolvePeriod(agency: ObTaxAgency, periodStart: string) {
    const period = periodFromStart(
      agency.startDate,
      agency.filingFrequency,
      periodStart,
    );
    if (period.periodStart > today()) {
      throw taxError(SalesTaxError.TAX_PERIOD_IN_FUTURE);
    }
    return period;
  }

  private async isFiled(
    agencyId: number,
    periodStart: string,
    trx: Knex.Transaction,
  ) {
    const f = await this.filingModel()
      .query(trx)
      .modify('active')
      .findOne({ agency_id: agencyId, period_start: periodStart });
    return Boolean(f);
  }

  // ------------------------------------------------- payments and adjustments

  public async getPayments(query: GetTaxPaymentsQueryDto = {}) {
    const payments = await this.paymentModel()
      .query()
      .onBuild((q) => {
        if (query.agencyId) q.where('agency_id', query.agencyId);
        if (query.type) q.where('type', query.type);
        if (query.includeVoided === false) q.whereNull('voided_at');
      })
      .orderBy([
        { column: 'date', order: 'desc' },
        { column: 'id', order: 'desc' },
      ]);
    return { payments };
  }

  public async getPayment(id: number, trx?: Knex.Transaction) {
    const doc = await this.paymentModel().query(trx).findById(id);
    if (!doc) throw taxError(SalesTaxError.TAX_PAYMENT_NOT_FOUND);
    return doc;
  }

  /**
   * `authorizeFiling` runs before anything is read or written, and only when
   * `dto.fileReturn` is set: filing a period needs the same permission as the dedicated
   * file endpoint (TaxRate Edit), which the payment route's own permissions don't imply.
   */
  public async createPayment(
    dto: CreateTaxPaymentDto,
    authorizeFiling: () => void,
    outerTrx?: Knex.Transaction,
  ) {
    if (dto.fileReturn) authorizeFiling();
    return this.uow.withTransaction(async (trx) => {
      const date = ymd(dto.paymentDate);
      await this.lockingGuard.transactionsLockingGuard(
        date,
        TransactionsLockingGroup.Financial,
      );
      if (toMilli(dto.amount) <= 0) {
        throw taxError(SalesTaxError.TAX_PAYMENT_AMOUNT_INVALID);
      }
      const agency = await this.activeAgency(dto.agencyId, trx);
      const period = this.resolvePeriod(agency, dto.periodStart);
      const baseCurrency = await this.baseCurrency();
      const bank = await this.accountModel()
        .query(trx)
        .findById(dto.bankAccountId);
      if (
        !bank ||
        !bank.active ||
        ![ACCOUNT_TYPE.BANK, ACCOUNT_TYPE.CASH].includes(bank.accountType) ||
        (bank.currencyCode &&
          baseCurrency &&
          bank.currencyCode !== baseCurrency)
      ) {
        throw taxError(SalesTaxError.TAX_PAYMENT_ACCOUNT_INVALID);
      }
      const doc = await this.paymentModel()
        .query(trx)
        .insertAndFetch({
          type: 'payment',
          agencyId: agency.id,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          date,
          amount: fromMilli(toMilli(dto.amount)),
          bankAccountId: bank.id,
          referenceNo: dto.referenceNo ?? null,
          memo: dto.memo ?? null,
          currencyCode: baseCurrency || bank.currencyCode,
          userId: this.cls.get('userId') ?? null,
        } as any);
      await this.postDoc(doc, agency, false, trx);
      if (
        dto.fileReturn &&
        !(await this.isFiled(agency.id, period.periodStart, trx))
      ) {
        await this.fileInTransaction(agency, period, trx);
      }
      return this.getPayment(doc.id, trx);
    }, outerTrx);
  }

  public createAdjustment(
    dto: CreateTaxAdjustmentDto,
    outerTrx?: Knex.Transaction,
  ) {
    return this.uow.withTransaction(async (trx) => {
      const date = ymd(dto.adjustmentDate);
      await this.lockingGuard.transactionsLockingGuard(
        date,
        TransactionsLockingGroup.Financial,
      );
      if (toMilli(dto.amount) === 0) {
        throw taxError(SalesTaxError.TAX_PAYMENT_AMOUNT_INVALID);
      }
      const agency = await this.activeAgency(dto.agencyId, trx);
      const period = this.resolvePeriod(agency, dto.periodStart);
      if (await this.isFiled(agency.id, period.periodStart, trx)) {
        throw taxError(SalesTaxError.TAX_PERIOD_FILED);
      }
      const account = await this.accountModel()
        .query(trx)
        .findById(dto.accountId);
      if (
        !account ||
        !account.active ||
        !ADJUSTMENT_ACCOUNT_TYPES.includes(account.accountType)
      ) {
        throw taxError(SalesTaxError.TAX_ADJUSTMENT_ACCOUNT_INVALID);
      }
      const doc = await this.paymentModel()
        .query(trx)
        .insertAndFetch({
          type: 'adjustment',
          agencyId: agency.id,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          date,
          amount: fromMilli(toMilli(dto.amount)),
          accountId: account.id,
          reason: dto.reason,
          memo: dto.memo ?? null,
          currencyCode: (await this.baseCurrency()) || account.currencyCode,
          userId: this.cls.get('userId') ?? null,
        } as any);
      await this.postDoc(doc, agency, false, trx);
      return this.getPayment(doc.id, trx);
    }, outerTrx);
  }

  /** Void: reversing GL rows on the document date; the document stays, `status voided`. */
  /**
   * `authorize` runs once the record is loaded, before anything is locked or posted: the
   * controller uses it to require the kind's own permission (a payment moves money, an
   * adjustment is a journal entry).
   */
  public voidPayment(
    id: number,
    dto: VoidTaxPaymentDto,
    authorize: (type: TaxDocType) => void,
  ) {
    return this.uow.withTransaction(async (trx) => {
      const doc = await this.paymentModel().query(trx).findById(id).forUpdate();
      if (!doc) throw taxError(SalesTaxError.TAX_PAYMENT_NOT_FOUND);
      authorize(doc.type as TaxDocType);
      if (doc.voidedAt)
        throw taxError(SalesTaxError.TAX_PAYMENT_ALREADY_VOIDED);
      await this.lockingGuard.transactionsLockingGuard(
        ymd(doc.date),
        TransactionsLockingGroup.Financial,
      );
      const agency = await this.lockAgency(doc.agencyId, trx);
      if (
        doc.type === 'adjustment' &&
        (await this.isFiled(doc.agencyId, ymd(doc.periodStart), trx))
      ) {
        throw taxError(SalesTaxError.TAX_PERIOD_FILED);
      }
      await this.postDoc(doc, agency, true, trx);
      await this.paymentModel()
        .query(trx)
        .findById(id)
        .patch({
          voidedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
          voidedBy: this.cls.get('userId') ?? null,
          voidReason: dto.reason ?? null,
        } as any);
      return this.getPayment(id, trx);
    });
  }

  private async postDoc(
    doc: ObTaxPayment,
    agency: ObTaxAgency,
    reverse: boolean,
    trx: Knex.Transaction,
  ) {
    const otherId = doc.type === 'payment' ? doc.bankAccountId : doc.accountId;
    const accounts = await this.accountModel()
      .query(trx)
      .whereIn('id', [agency.liabilityAccountId, otherId].filter(Boolean));
    const normals = Object.fromEntries(
      accounts.map((a) => [a.id, a.accountNormal]),
    );
    const entries = buildTaxPaymentEntries(
      {
        id: doc.id,
        type: doc.type,
        date: ymd(doc.date),
        amount: doc.amount,
        currencyCode: doc.currencyCode,
        bankAccountId: doc.bankAccountId,
        accountId: doc.accountId,
        referenceNo: doc.referenceNo,
        memo: doc.memo,
        userId: doc.userId,
      },
      agency.liabilityAccountId,
      normals,
    );
    // Branches on: the GL rows take the primary branch (a void mirrors what it reverses).
    const branched = this.primaryDimensions
      ? await this.primaryDimensions.fillLedgerEntries(entries, trx)
      : entries;
    await this.ledgerStorage.commit(
      new Ledger(reverse ? reverseEntries(branched) : branched),
      trx,
    );
  }

  /** The agency, row-locked for the rest of the transaction; must be active. */
  private async activeAgency(id: number, trx: Knex.Transaction) {
    const agency = await this.lockAgency(id, trx);
    if (!agency.active) throw taxError(SalesTaxError.TAX_AGENCY_INACTIVE);
    return agency;
  }

  private async baseCurrency(): Promise<string | undefined> {
    const meta = await this.tenancyContext.getTenantMetadata();
    return meta?.baseCurrency;
  }
}
