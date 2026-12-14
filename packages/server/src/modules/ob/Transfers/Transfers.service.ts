import { Inject, Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Account } from '@/modules/Accounts/models/Account.model';
import { CreateBankTransactionService } from '@/modules/BankingTransactions/commands/CreateBankTransaction.service';
import { CreateBankTransactionDto } from '@/modules/BankingTransactions/dtos/CreateBankTransaction.dto';
import { validateTransfer } from './Transfers.utils';
import { CreateTransferDto } from './dtos/Transfer.dto';

/**
 * Evenbooks M8 P2: Transfer and Pay down credit card. Validates (from != to, money accounts,
 * amount, home currency), then delegates to the engine cashflow create service as a published
 * `transfer_to_account` (Cr from, Dr to; reference type CashflowTransaction). Read, void and
 * bank-feed matching stay on the engine/A1 cashflow paths.
 */
@Injectable()
export class TransfersService {
  constructor(
    private readonly createBankTransaction: CreateBankTransactionService,
    private readonly tenancyContext: TenancyContext,
    private readonly cls: ClsService,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
  ) {}

  public async createTransfer(dto: CreateTransferDto) {
    const [from, to, meta] = await Promise.all([
      this.accountModel().query().findById(dto.fromAccountId),
      this.accountModel().query().findById(dto.toAccountId),
      this.tenancyContext.getTenantMetadata(),
    ]);
    validateTransfer({
      from,
      to,
      amount: dto.amount,
      baseCurrency: meta?.baseCurrency,
      kind: dto.kind || 'transfer',
    });
    const cashflowDto = {
      date: dto.date as any,
      transactionType: 'transfer_to_account',
      cashflowAccountId: dto.fromAccountId,
      creditAccountId: dto.toAccountId,
      amount: dto.amount,
      exchangeRate: 1,
      description: dto.memo ?? '',
      referenceNo: dto.referenceNo,
      transactionNumber: dto.transactionNumber,
      branchId: dto.branchId,
      publish: true,
    } as CreateBankTransactionDto;
    return this.createBankTransaction.newCashflowTransaction(
      cashflowDto,
      this.cls.get('userId'),
    );
  }
}
