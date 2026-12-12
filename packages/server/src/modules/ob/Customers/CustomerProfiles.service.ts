import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { Customer } from '@/modules/Customers/models/Customer';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { ObCustomerProfile } from './models/ObCustomerProfile.model';
import { PaymentTermsService } from './PaymentTerms.service';
import {
  ObCustomersError,
  ObRuleError,
  creditCheck,
  validateParentAssignment,
  ancestorsOf,
} from './ObCustomers.utils';
import { EditCustomerProfileDto } from './dtos/ObCustomers.dto';

const round = (n: number) => Math.round(n * 1000) / 1000;

/** Evenbooks A4: customer terms, sub-customer hierarchy, tax exemption and credit limit. */
@Injectable()
export class CustomerProfilesService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly paymentTerms: PaymentTermsService,

    @Inject(ObCustomerProfile.name)
    private readonly profileModel: TenantModelProxy<typeof ObCustomerProfile>,

    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,

    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>,
  ) {}

  private async getCustomerOrThrow(id: number, trx?: Knex.Transaction) {
    const customer = await this.customerModel().query(trx).findById(id);
    if (!customer) {
      throw new ServiceError(
        'CUSTOMER_NOT_FOUND',
        'Customer not found.',
        null,
        404,
      );
    }
    return customer;
  }

  /** customer id → parent id for every customer with a profile. */
  /**
   * customer id → parent id for every customer with a profile. `lock` takes
   * FOR UPDATE row and gap locks on the whole table, which serialises concurrent
   * reparenting so two edits cannot both pass the cycle check.
   */
  public async getParentsMap(
    trx?: Knex.Transaction,
    options: { lock?: boolean } = {},
  ) {
    const query = this.profileModel()
      .query(trx)
      .select('customerId', 'parentCustomerId');
    if (options.lock) query.forUpdate();
    const rows = await query;
    return new Map<number, number | null>(
      rows.map((r) => [r.customerId, r.parentCustomerId || null]),
    );
  }

  public getProfileRow(customerId: number, trx?: Knex.Transaction) {
    return this.profileModel().query(trx).findById(customerId);
  }

  /** Ids of the customer and every sub-customer below it. */
  private subtreeIds(id: number, parents: Map<number, number | null>) {
    const ids = [id];
    for (let i = 0; i < ids.length; i++) {
      for (const [child, parent] of parents) {
        if (parent === ids[i] && !ids.includes(child)) ids.push(child);
      }
    }
    return ids;
  }

  /** Open (delivered, unpaid) invoice amount per customer, in the invoice currency. */
  private async openBalances(customerIds: number[]) {
    const invoices = await this.saleInvoiceModel()
      .query()
      .whereIn('customer_id', customerIds)
      .whereNotNull('delivered_at')
      .modify('dueInvoices');
    const byId = new Map<number, number>();
    for (const inv of invoices) {
      byId.set(inv.customerId, (byId.get(inv.customerId) || 0) + inv.dueAmount);
    }
    return byId;
  }

  public async getProfile(customerId: number) {
    const customer = await this.getCustomerOrThrow(customerId);
    const row = await this.getProfileRow(customerId);
    const parents = await this.getParentsMap();
    const subtree = this.subtreeIds(customerId, parents);
    const balances = await this.openBalances(subtree);
    const own = round(balances.get(customerId) || 0);
    const rollup = round(
      subtree.reduce((s, id) => s + (balances.get(id) || 0), 0),
    );
    const depth = ancestorsOf(customerId, parents).ids.length;
    const creditLimit =
      row?.creditLimit === null || row?.creditLimit === undefined
        ? null
        : Number(row.creditLimit);

    return {
      customerId,
      displayName: customer.displayName,
      currencyCode: customer.currencyCode,
      paymentTermId: row?.paymentTermId ?? null,
      parentCustomerId: row?.parentCustomerId ?? null,
      isSubCustomer: !!row?.parentCustomerId,
      billWithParent: !!row?.billWithParent,
      depth,
      subCustomerIds: [...parents]
        .filter(([, p]) => p === customerId)
        .map(([c]) => c),
      taxExempt: !!row?.taxExempt,
      taxExemptReason: row?.taxExemptReason ?? null,
      taxExemptionDetails: row?.taxExemptionDetails ?? null,
      creditLimit,
      openBalance: own,
      openBalanceWithSubCustomers: rollup,
      availableCredit:
        creditLimit === null ? null : round(creditLimit - rollup),
    };
  }

  public async editProfile(customerId: number, dto: EditCustomerProfileDto) {
    await this.uow.withTransaction(async (trx) => {
      const customer = await this.getCustomerOrThrow(customerId, trx);
      const current = await this.getProfileRow(customerId, trx);
      const has = (k: keyof EditCustomerProfileDto) => dto[k] !== undefined;
      const next: Partial<ObCustomerProfile> = {};

      if (has('paymentTermId')) {
        if (dto.paymentTermId)
          await this.paymentTerms.getTerm(dto.paymentTermId, trx);
        next.paymentTermId = dto.paymentTermId || null;
      }
      if (has('parentCustomerId')) {
        // Lock first so the cycle check and the write are atomic.
        const parents = await this.getParentsMap(trx, { lock: true });
        if (dto.parentCustomerId) {
          const parent = await this.customerModel()
            .query(trx)
            .findById(dto.parentCustomerId);
          if (!parent) {
            throw new ServiceError(
              ObCustomersError.PARENT_CUSTOMER_NOT_FOUND,
              'The parent customer was not found.',
            );
          }
          const currencies = new Map([
            [customer.id, customer.currencyCode],
            [parent.id, parent.currencyCode],
          ]);
          this.rethrow(() =>
            validateParentAssignment({
              customerId,
              parentId: parent.id,
              parents,
              currency: (id) => currencies.get(id),
            }),
          );
        }
        next.parentCustomerId = dto.parentCustomerId || null;
      }
      if (has('billWithParent')) next.billWithParent = !!dto.billWithParent;
      if (has('taxExempt')) next.taxExempt = !!dto.taxExempt;
      if (has('taxExemptReason'))
        next.taxExemptReason = dto.taxExemptReason || null;
      if (has('taxExemptionDetails'))
        next.taxExemptionDetails = dto.taxExemptionDetails || null;
      if (has('creditLimit'))
        next.creditLimit = dto.creditLimit === null ? null : dto.creditLimit;

      const merged = { ...(current || {}), ...next } as ObCustomerProfile;
      if (!merged.parentCustomerId) next.billWithParent = false;
      if (merged.taxExempt && !merged.taxExemptReason) {
        throw new ServiceError(
          ObCustomersError.TAX_EXEMPT_REASON_REQUIRED,
          'Choose a reason for the tax exemption.',
        );
      }
      if (!merged.taxExempt) {
        next.taxExemptReason = null;
        next.taxExemptionDetails = null;
      }

      if (current && Object.keys(next).length > 0) {
        await this.profileModel()
          .query(trx)
          .patch(next)
          .where('customer_id', customerId);
      } else if (!current) {
        await this.profileModel()
          .query(trx)
          .insert({
            customerId,
            billWithParent: false,
            taxExempt: false,
            ...next,
          });
      }
    });
    return this.getProfile(customerId);
  }

  /** Credit-limit warnings for adding `amount` to the customer (never blocks). */
  public async creditCheck(customerId: number, amount = 0) {
    await this.getCustomerOrThrow(customerId);
    const parents = await this.getParentsMap();
    const chainIds = [customerId, ...ancestorsOf(customerId, parents).ids];
    const allIds = [
      ...new Set(chainIds.flatMap((id) => this.subtreeIds(id, parents))),
    ];
    const balances = await this.openBalances(allIds);
    const profiles = await this.profileModel()
      .query()
      .whereIn('customer_id', chainIds);
    const customers = await this.customerModel()
      .query()
      .whereIn('id', chainIds);
    const chain = chainIds.map((id) => {
      const p = profiles.find((r) => r.customerId === id);
      return {
        id,
        displayName: customers.find((c) => c.id === id)?.displayName,
        creditLimit:
          p?.creditLimit === null || p?.creditLimit === undefined
            ? null
            : Number(p.creditLimit),
        openBalance: this.subtreeIds(id, parents).reduce(
          (s, cid) => s + (balances.get(cid) || 0),
          0,
        ),
      };
    });
    return { customerId, amount, ...creditCheck({ chain, amount }) };
  }

  /** Blocks deleting a customer that still has sub-customers. */
  public async assertNoSubCustomers(customerId: number) {
    const child = await this.profileModel()
      .query()
      .where('parent_customer_id', customerId)
      .first();
    if (child) {
      throw new ServiceError(
        ObCustomersError.CUSTOMER_HAS_SUB_CUSTOMERS,
        'Move or delete the sub-customers first.',
      );
    }
  }

  private rethrow(fn: () => void) {
    try {
      fn();
    } catch (e) {
      if (e instanceof ObRuleError)
        throw new ServiceError(e.errorType, e.message);
      throw e;
    }
  }
}
