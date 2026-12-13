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
import { PaymentReceiveAction } from '@/modules/PaymentReceived/types/PaymentReceived.types';
import { CustomerDepositsService } from './CustomerDeposits.service';
import {
  ApplyCustomerDepositDto,
  CreateCustomerDepositDto,
  GetCustomerDepositAllocationsQueryDto,
  GetCustomerDepositsQueryDto,
  RefundCustomerDepositDto,
  VoidCustomerDepositDto,
} from './dtos/CustomerDeposit.dto';

/** Evenbooks B1: customer deposits (retainers) held as a liability. */
@Controller('ob/customer-deposits')
@ApiTags('Evenbooks - Customer deposits')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObCustomerDepositsController {
  constructor(private readonly deposits: CustomerDepositsService) {}

  @Get('settings')
  @RequirePermission(PaymentReceiveAction.View, AbilitySubject.PaymentReceive)
  @ApiOperation({
    operationId: 'getCustomerDepositSettings',
    summary: 'The default Customer Deposits liability account (or null).',
  })
  getSettings() {
    return this.deposits.getSettings();
  }

  @Get()
  @RequirePermission(PaymentReceiveAction.View, AbilitySubject.PaymentReceive)
  @ApiOperation({ operationId: 'getCustomerDeposits' })
  getDeposits(@Query() query: GetCustomerDepositsQueryDto) {
    return this.deposits.getDeposits(query);
  }

  @Get(':id')
  @RequirePermission(PaymentReceiveAction.View, AbilitySubject.PaymentReceive)
  @ApiOperation({ operationId: 'getCustomerDeposit' })
  getDeposit(@Param('id', ParseIntPipe) id: number) {
    return this.deposits.getDeposit(id);
  }

  @Post()
  @RequirePermission(PaymentReceiveAction.Create, AbilitySubject.PaymentReceive)
  @ApiOperation({
    operationId: 'createCustomerDeposit',
    summary: 'Receive a customer deposit (retainer) into a liability account.',
  })
  createDeposit(@Body() dto: CreateCustomerDepositDto) {
    return this.deposits.createDeposit(dto);
  }

  @Post(':id/apply')
  @RequirePermission(PaymentReceiveAction.Edit, AbilitySubject.PaymentReceive)
  @ApiOperation({
    operationId: 'applyCustomerDeposit',
    summary: 'Apply a customer deposit to invoices.',
  })
  applyDeposit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApplyCustomerDepositDto,
  ) {
    return this.deposits.applyDeposit(id, dto);
  }

  @Post(':id/refund')
  @RequirePermission(PaymentReceiveAction.Edit, AbilitySubject.PaymentReceive)
  @ApiOperation({
    operationId: 'refundCustomerDeposit',
    summary: 'Refund the unused part of a customer deposit.',
  })
  refundDeposit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RefundCustomerDepositDto,
  ) {
    return this.deposits.refundDeposit(id, dto);
  }

  @Post(':id/void')
  @RequirePermission(PaymentReceiveAction.Delete, AbilitySubject.PaymentReceive)
  @ApiOperation({ operationId: 'voidCustomerDeposit' })
  voidDeposit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VoidCustomerDepositDto,
  ) {
    return this.deposits.voidDeposit(id, dto?.reason);
  }

  @Delete(':id')
  @RequirePermission(PaymentReceiveAction.Delete, AbilitySubject.PaymentReceive)
  @ApiOperation({
    operationId: 'deleteCustomerDeposit',
    summary: 'Delete (void and hide) a customer deposit.',
  })
  deleteDeposit(@Param('id', ParseIntPipe) id: number) {
    return this.deposits.deleteDeposit(id);
  }
}

/** Evenbooks B1: applications and refunds of customer deposits. */
@Controller('ob/customer-deposit-allocations')
@ApiTags('Evenbooks - Customer deposits')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObCustomerDepositAllocationsController {
  constructor(private readonly deposits: CustomerDepositsService) {}

  @Get()
  @RequirePermission(PaymentReceiveAction.View, AbilitySubject.PaymentReceive)
  @ApiOperation({
    operationId: 'getInvoiceCustomerDepositAllocations',
    summary: 'Live customer deposit applications to an invoice.',
  })
  getAllocations(@Query() query: GetCustomerDepositAllocationsQueryDto) {
    return this.deposits.getInvoiceAllocations(query.invoiceId);
  }

  @Post(':id/void')
  @RequirePermission(PaymentReceiveAction.Edit, AbilitySubject.PaymentReceive)
  @ApiOperation({
    operationId: 'voidCustomerDepositAllocation',
    summary: 'Void a deposit application (back to the invoice) or refund.',
  })
  voidAllocation(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VoidCustomerDepositDto,
  ) {
    return this.deposits.voidAllocation(id, dto?.reason);
  }
}
