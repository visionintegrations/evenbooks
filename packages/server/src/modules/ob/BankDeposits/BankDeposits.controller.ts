import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CashflowAction } from '@/modules/BankingTransactions/types/BankingTransactions.types';
import { PaymentReceiveAction } from '@/modules/PaymentReceived/types/PaymentReceived.types';
import { BankDepositsService } from './BankDeposits.service';
import { UndepositedFundsService } from './UndepositedFunds.service';
import { CustomerCreditsService } from './CustomerCredits.service';
import {
  ApplyCustomerCreditDto,
  CreateBankDepositDto,
  GetBankDepositsQueryDto,
  VoidBankDepositDto,
} from './dtos/BankDeposit.dto';

/** Evenbooks A5: Undeposited Funds ("Payments to deposit"). */
@Controller('ob/undeposited-funds')
@ApiTags('Evenbooks - Bank deposits')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObUndepositedFundsController {
  constructor(private readonly undeposited: UndepositedFundsService) {}

  @Get()
  @RequirePermission(PaymentReceiveAction.View, AbilitySubject.PaymentReceive)
  @ApiOperation({
    summary: 'The Undeposited Funds account (default Deposit to).',
  })
  getAccount() {
    return this.undeposited.getAccount();
  }

  @Get('items')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    summary: 'Payments and sales receipts waiting to be deposited.',
  })
  getItems() {
    return this.undeposited.getItems();
  }

  @Get('reconciliation')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  @ApiOperation({
    summary: 'Undeposited Funds ledger balance vs. undeposited items.',
  })
  getReconciliation() {
    return this.undeposited.getReconciliation();
  }
}

/** Evenbooks A5: bank deposits. */
@Controller('ob/bank-deposits')
@ApiTags('Evenbooks - Bank deposits')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObBankDepositsController {
  constructor(private readonly deposits: BankDepositsService) {}

  @Get()
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  getDeposits(@Query() query: GetBankDepositsQueryDto) {
    return this.deposits.getDeposits(query);
  }

  @Get(':id')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  getDeposit(@Param('id', ParseIntPipe) id: number) {
    return this.deposits.getDeposit(id);
  }

  @Post()
  @RequirePermission(CashflowAction.Create, AbilitySubject.Cashflow)
  @ApiOperation({ summary: 'Create and post a bank deposit.' })
  createDeposit(@Body() dto: CreateBankDepositDto) {
    return this.deposits.createDeposit(dto);
  }

  @Post(':id/void')
  @RequirePermission(CashflowAction.Delete, AbilitySubject.Cashflow)
  @ApiOperation({
    summary: 'Void a deposit; its payments return to Undeposited Funds.',
  })
  voidDeposit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VoidBankDepositDto,
  ) {
    return this.deposits.voidDeposit(id, dto);
  }

  @Delete(':id')
  @RequirePermission(CashflowAction.Delete, AbilitySubject.Cashflow)
  @ApiOperation({ summary: 'Delete (void and hide) a deposit.' })
  deleteDeposit(@Param('id', ParseIntPipe) id: number) {
    return this.deposits.deleteDeposit(id);
  }
}

/** Evenbooks A5: unapplied customer payments (customer credit). */
@Controller('ob')
@ApiTags('Evenbooks - Customer credits')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObCustomerCreditsController {
  constructor(private readonly credits: CustomerCreditsService) {}

  @Get('customers/:id/credits')
  @RequirePermission(PaymentReceiveAction.View, AbilitySubject.PaymentReceive)
  @ApiOperation({ summary: "The customer's unapplied payments." })
  getCredits(@Param('id', ParseIntPipe) id: number) {
    return this.credits.getCredits(id);
  }

  @Post('customer-credits/apply')
  @RequirePermission(PaymentReceiveAction.Edit, AbilitySubject.PaymentReceive)
  @ApiOperation({ summary: 'Apply an unapplied payment to invoices.' })
  applyCredit(@Body() dto: ApplyCustomerCreditDto) {
    return this.credits.applyCredit(dto);
  }
}
