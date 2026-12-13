import { Model } from 'objection';
import { BaseModel } from '@/models/Model';
import { Customer } from '@/modules/Customers/models/Customer';
import { ObCustomerDepositAllocation } from './ObCustomerDepositAllocation.model';
import { summarizeDeposit } from '../CustomerDeposits.utils';

/** Evenbooks B1: a customer deposit (retainer) received and held as a liability. */
export class ObCustomerDeposit extends BaseModel {
  customerId!: number;
  depositDate!: Date | string;
  referenceNo?: string | null;
  paymentMethod?: string | null;
  memo?: string | null;
  depositAccountId!: number;
  liabilityAccountId!: number;
  amount!: number;
  currencyCode!: string;
  branchId?: number | null;
  userId?: number | null;
  voidedAt?: Date | string | null;
  voidedBy?: number | null;
  voidReason?: string | null;
  deletedAt?: Date | string | null;
  allocations?: ObCustomerDepositAllocation[];

  static get tableName() {
    return 'ob_customer_deposits';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }

  static get virtualAttributes() {
    return ['applied', 'refunded', 'remaining', 'status'];
  }

  private get summary() {
    return summarizeDeposit(this, this.allocations || []);
  }

  /** Requires `allocations` to be fetched. */
  get applied() {
    return this.summary.applied;
  }

  get refunded() {
    return this.summary.refunded;
  }

  get remaining() {
    return this.summary.remaining;
  }

  get status() {
    return this.summary.status;
  }

  static get relationMappings() {
    return {
      allocations: {
        relation: Model.HasManyRelation,
        modelClass: ObCustomerDepositAllocation,
        join: {
          from: 'ob_customer_deposits.id',
          to: 'ob_customer_deposit_allocations.depositId',
        },
      },
      customer: {
        relation: Model.BelongsToOneRelation,
        modelClass: Customer,
        join: {
          from: 'ob_customer_deposits.customerId',
          to: 'contacts.id',
        },
        filter: (query) => query.where('contact_service', 'customer'),
      },
    };
  }
}
