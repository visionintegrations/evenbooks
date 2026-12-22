import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import type { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { assertLedgerRowsUnlocked } from '../Void/ledgerGuards';
import { UndepositedFundsService } from '../BankDeposits/UndepositedFunds.service';
import {
  isBalanced,
  reverseStoredRows,
} from '../BankDeposits/BankDeposits.utils';
import { ObPaymentIntent } from './models/ObPaymentIntent.model';
import { ObPaymentFee } from './models/ObPaymentFee.model';
import { PaymentProviderRegistry } from './providers/PaymentProviderRegistry';
import type { ProviderEvent } from './providers/PaymentProvider';
import { PaymentsSettingsService } from './PaymentsSettings.service';
import { decideFee, FEE_ERRORS, FeeStatus } from './Payments.fees';
import { milliToDecimal, milliToNumber, toMilli } from './Payments.money';
import { ReconciliationLinksService } from '@/modules/ob/BankFeed/ReconciliationLinks.service';

export const PAYMENT_FEE_REFERENCE = 'ObPaymentFee';

/** Fee states that are settled: a redelivery does not look again. */
const FINAL_FEE_STATUSES: string[] = ['posted', 'on_deposit', 'zero', 'voided'];

const nowSql = () => moment().format('YYYY-MM-DD HH:mm:ss');
const ymd = (d: unknown) => moment(d as any).format('YYYY-MM-DD');

export function feeView(f: ObPaymentFee) {
  return {
    id: f.id,
    intentId: f.intentId,
    paymentReceivedId: f.paymentReceivedId ?? null,
    feeAccountId: f.feeAccountId,
    depositAccountId: f.depositAccountId,
    amount: milliToNumber(toMilli(f.amount as any)),
    currencyCode: f.currencyCode,
    feeDate: ymd(f.feeDate),
    providerFeeRef: f.providerFeeRef ?? null,
    voidedAt: f.voidedAt ?? null,
    voidReason: f.voidReason ?? null,
  };
}

/**
 * Evenbooks M7d: processing fees of online payments (design D1-D5).
 *
 * After a payment commits, `ensureFee` posts at most one `ObPaymentFee` document per intent:
 * Dr fee account / Cr the payment's deposit account, dated the payment date. Not when the payment
 * sits in Undeposited Funds (the fee then goes on the A5 bank deposit). The provider lookup runs
 * outside any DB transaction; a refused fee never undoes the payment (`fee_status = 'failed'`,
 * retried by a redelivered webhook). Refunds never reverse the fee; `voidFee` is for corrections.
 */
@Injectable()
export class PaymentFeeService {
  private readonly logger = new Logger('ObPaymentsFee');

  constructor(
    private readonly registry: PaymentProviderRegistry,
    private readonly settings: PaymentsSettingsService,
    private readonly undepositedFunds: UndepositedFundsService,
    private readonly ledgerStorage: LedgerStorageService,
    private readonly lockingGuard: TransactionsLockingGuard,
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,

    @Inject(ObPaymentIntent.name)
    private readonly intentModel: TenantModelProxy<typeof ObPaymentIntent>,

    @Inject(ObPaymentFee.name)
    private readonly feeModel: TenantModelProxy<typeof ObPaymentFee>,

    @Inject(PaymentReceived.name)
    private readonly paymentModel: TenantModelProxy<typeof PaymentReceived>,

    @Inject(AccountTransaction.name)
    private readonly transactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
    private readonly reconciliationLinks: ReconciliationLinksService,
  ) {}

  /** Idempotent: an existing fee row or a settled `fee_status` is a no-op. Never throws. */
  async ensureFee(
    intentId: number,
    event: Pick<ProviderEvent, 'feeMinor' | 'currency'>,
  ): Promise<FeeStatus | null> {
    try {
      return await this.ensureFeeOrThrow(intentId, event);
    } catch (e) {
      this.logger.error(
        `Could not post the processing fee of intent ${intentId}: ${
          e instanceof Error ? e.message : 'error'
        }; fee_status=failed`,
      );
      try {
        await this.intentModel()
          .query()
          .findById(intentId)
          .where((q) =>
            q.whereNull('feeStatus').orWhereNot('feeStatus', 'posted'),
          )
          .patch({ feeStatus: 'failed' } as any);
      } catch {
        // The log line above is the record.
      }
      return 'failed';
    }
  }

  private async ensureFeeOrThrow(
    intentId: number,
    event: Pick<ProviderEvent, 'feeMinor' | 'currency'>,
  ): Promise<FeeStatus | null> {
    const intent = await this.intentModel().query().findById(intentId);
    if (!intent?.paymentReceivedId || intent.receivedAmount == null) {
      return null;
    }
    if (intent.feeStatus && FINAL_FEE_STATUSES.includes(intent.feeStatus)) {
      return intent.feeStatus as FeeStatus;
    }
    const payment = await this.paymentModel()
      .query()
      .findById(intent.paymentReceivedId);
    if (!payment) return null;
    const uf = await this.undepositedFunds.findAccount();
    const inUf = !!uf && payment.depositAccountId === uf.id;

    // The provider lookup happens outside any transaction (M7c rule).
    let feeMinor = event.feeMinor;
    let feeCurrency: string | null = event.currency;
    let feeRef: string | null = null;
    if (!inUf && (feeMinor === null || feeMinor === undefined)) {
      const provider = this.registry.enabled(intent.provider);
      const found = provider?.lookupFee
        ? await provider.lookupFee(intent.providerRef!)
        : null;
      if (found) {
        feeMinor = found.feeMinor;
        feeCurrency = found.currency;
        feeRef = found.ref;
      }
    }
    const decision = decideFee({
      depositIsUndepositedFunds: inUf,
      feeMinor,
      feeCurrency,
      intentCurrency: intent.currencyCode,
      receivedMilli: toMilli(intent.receivedAmount as any),
    });
    const skipStatus: FeeStatus | null =
      'status' in decision ? decision.status : null;
    const feeMilli = 'milli' in decision ? decision.milli : 0;

    return this.uow.withTransaction(async (trx) => {
      const locked = await this.intentModel()
        .query(trx)
        .findById(intentId)
        .forUpdate();
      const existing = await this.feeModel().query(trx).findOne({ intentId });
      if (!locked || existing) {
        return (locked?.feeStatus as FeeStatus) ?? 'posted';
      }
      if (skipStatus) {
        await this.intentModel()
          .query(trx)
          .findById(intentId)
          .patch({ feeStatus: skipStatus } as any);
        return skipStatus;
      }
      const feeAccount = await this.settings.feeAccount(trx);
      const feeDate = ymd(payment.paymentDate);
      const fee = await this.feeModel()
        .query(trx)
        .insertAndFetch({
          intentId,
          paymentReceivedId: payment.id,
          feeAccountId: feeAccount.id,
          depositAccountId: payment.depositAccountId,
          amount: milliToDecimal(feeMilli),
          currencyCode: intent.currencyCode,
          feeDate,
          providerFeeRef: feeRef,
        } as any);
      const common = {
        currencyCode: intent.currencyCode,
        exchangeRate: 1,
        date: feeDate,
        transactionType: PAYMENT_FEE_REFERENCE,
        transactionId: fee.id,
        transactionNumber: payment.paymentReceiveNo || undefined,
        referenceNumber: payment.referenceNo || undefined,
        userId: this.cls.get('userId') ?? undefined,
        branchId: payment.branchId ?? undefined,
        note: `Payment processing fee (${intent.provider})`,
      };
      const amount = milliToNumber(feeMilli);
      const entries: ILedgerEntry[] = [
        {
          ...common,
          debit: amount,
          credit: 0,
          accountId: feeAccount.id,
          accountNormal: feeAccount.accountNormal || 'debit',
          index: 1,
        },
        {
          ...common,
          debit: 0,
          credit: amount,
          accountId: payment.depositAccountId,
          accountNormal: 'debit',
          index: 2,
        },
      ];
      await this.ledgerStorage.commit(new Ledger(entries), trx);
      await this.intentModel()
        .query(trx)
        .findById(intentId)
        .patch({
          feeStatus: 'posted',
          feeAmount: milliToDecimal(feeMilli),
        } as any);
      return 'posted' as FeeStatus;
    });
  }

  /** D5: corrections only. Reverses the stored rows on the fee date; the document is kept. */
  async voidFee(id: number, reason?: string) {
    return this.uow.withTransaction(async (trx) => {
      const fee = await this.feeModel().query(trx).findById(id).forUpdate();
      if (!fee) {
        throw new ServiceError(
          FEE_ERRORS.FEE_NOT_FOUND,
          'Processing fee not found.',
          null,
          HttpStatus.NOT_FOUND,
        );
      }
      if (fee.voidedAt) {
        throw new ServiceError(
          FEE_ERRORS.FEE_ALREADY_VOIDED,
          'This processing fee is already voided.',
          null,
          HttpStatus.CONFLICT,
        );
      }
      // M7e: the same closing-date / transactions lock as an A1 void (the override hook applies).
      try {
        await this.lockingGuard.transactionsLockingGuard(
          ymd(fee.feeDate),
          TransactionsLockingGroup.Sales,
        );
      } catch (e) {
        if (!(e instanceof ServiceError)) throw e;
        throw new ServiceError(
          FEE_ERRORS.FEE_PERIOD_CLOSED,
          'The fee is dated in a closed period. Post a journal entry in an open period instead.',
          null,
          HttpStatus.CONFLICT,
        );
      }
      // Before the ledger rows: the order a finish locks them in.
      await this.reconciliationLinks.lockDrafts(
        [PAYMENT_FEE_REFERENCE],
        id,
        trx,
      );
      const stored = await this.transactionModel()
        .query(trx)
        .where({ referenceType: PAYMENT_FEE_REFERENCE, referenceId: id })
        .forUpdate()
        .withGraphFetched('account');
      // M7e (B3): never reverse rows that a bank reconciliation or a bank match relies on.
      await assertLedgerRowsUnlocked(
        trx,
        {
          glTypes: [PAYMENT_FEE_REFERENCE],
          referenceId: id,
          glIds: stored.map((r) => r.id),
        },
        {
          reconciled: {
            code: FEE_ERRORS.FEE_RECONCILED,
            message:
              'The fee is part of a bank reconciliation. Undo the reconciliation first.',
          },
          matched: {
            code: FEE_ERRORS.FEE_MATCHED,
            message:
              'The fee is matched to a bank transaction. Undo the match first.',
          },
          status: HttpStatus.CONFLICT,
        },
      );
      const reversal = reverseStoredRows(stored as any);
      if (!stored.length || !isBalanced(reversal)) {
        throw new ServiceError(
          'PAYMENT_FEE_LEDGER_INVALID',
          'The fee has no balanced ledger rows to reverse.',
          null,
          HttpStatus.CONFLICT,
        );
      }
      await this.reconciliationLinks.untick(
        [PAYMENT_FEE_REFERENCE],
        id,
        stored,
        trx,
      );
      await this.ledgerStorage.commit(new Ledger(reversal), trx);
      await this.feeModel()
        .query(trx)
        .findById(id)
        .patch({
          voidedAt: nowSql(),
          voidedBy: this.cls.get('userId') ?? null,
          voidReason: reason ?? null,
        } as any);
      await this.intentModel()
        .query(trx)
        .findById(fee.intentId)
        .patch({ feeStatus: 'voided' } as any);
      const after = await this.feeModel().query(trx).findById(id);
      return { data: feeView(after!) };
    });
  }

  async list(intentId: number, trx?: Knex.Transaction) {
    const rows = await this.feeModel().query(trx).where({ intentId });
    return rows.map(feeView);
  }
}
