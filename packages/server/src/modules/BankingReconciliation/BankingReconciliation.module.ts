import { Module } from '@nestjs/common';
import { RegisterTenancyModel } from '../Tenancy/TenancyModels/Tenancy.module';
import { TenancyModule } from '../Tenancy/Tenancy.module';
import { PaymentReceived } from '../PaymentReceived/models/PaymentReceived';
import { BillPayment } from '../BillPayments/models/BillPayment';
import { Expense } from '../Expenses/models/Expense.model';
import { SaleReceipt } from '../SaleReceipts/models/SaleReceipt';
import { RefundCreditNote } from '../CreditNoteRefunds/models/RefundCreditNote';
import { RefundVendorCredit } from '../VendorCreditsRefund/models/RefundVendorCredit';
import { ObBankDepositLine } from '../ob/BankDeposits/models/ObBankDepositLine.model';
import { Contact } from '../Contacts/models/Contact';
import { BankReconciliation } from './models/BankReconciliation';
import { BankReconciliationTransaction } from './models/BankReconciliationTransaction';
import { BankingReconciliationController } from './BankingReconciliation.controller';
import { BankingReconciliationApplication } from './BankingReconciliationApplication.service';
import { BankingReconciliationRepository } from './queries/BankingReconciliationRepository';
import { GetBankReconciliationsService } from './queries/GetBankReconciliations.service';
import { GetBankReconciliationService } from './queries/GetBankReconciliation.service';
import { CreateBankReconciliationService } from './commands/CreateBankReconciliation.service';
import { UpdateBankReconciliationService } from './commands/UpdateBankReconciliation.service';
import { FinishBankReconciliationService } from './commands/FinishBankReconciliation.service';
import { UndoBankReconciliationService } from './commands/UndoBankReconciliation.service';
import { DeleteBankReconciliationService } from './commands/DeleteBankReconciliation.service';
import { BankReconciliationBeginningBalanceService } from './commands/BankReconciliationBeginningBalance.service';
import { BankReconciliationValidator } from './commands/BankReconciliationValidator.service';

const models = [
  RegisterTenancyModel(BankReconciliation),
  RegisterTenancyModel(BankReconciliationTransaction),
  RegisterTenancyModel(Contact),
  RegisterTenancyModel(PaymentReceived),
  RegisterTenancyModel(BillPayment),
  RegisterTenancyModel(Expense),
  RegisterTenancyModel(SaleReceipt),
  RegisterTenancyModel(RefundCreditNote),
  RegisterTenancyModel(RefundVendorCredit),
  RegisterTenancyModel(ObBankDepositLine),
];

@Module({
  imports: [TenancyModule, ...models],
  controllers: [BankingReconciliationController],
  providers: [
    BankingReconciliationRepository,
    BankReconciliationValidator,
    BankReconciliationBeginningBalanceService,
    GetBankReconciliationsService,
    GetBankReconciliationService,
    CreateBankReconciliationService,
    UpdateBankReconciliationService,
    FinishBankReconciliationService,
    UndoBankReconciliationService,
    DeleteBankReconciliationService,
    BankingReconciliationApplication,
  ],
  exports: [...models],
})
export class BankingReconciliationModule {}
