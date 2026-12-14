import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { SaleInvoiceAction } from '@/modules/SaleInvoices/SaleInvoice.types';
import { DelayedTransactionsService } from './DelayedTransactions.service';
import { DelayedInvoicesService } from './DelayedInvoices.service';
import {
  CreateInvoiceWithDelayedDto,
  DelayedTransactionDto,
  EditInvoiceWithDelayedDto,
  GetDelayedTransactionsQueryDto,
} from './dtos/DelayedTransaction.dto';

/** Evenbooks B3: delayed charges and delayed credits (non-posting). */
@Controller('ob/delayed-transactions')
@ApiTags('Evenbooks - Delayed charges and credits')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObDelayedTransactionsController {
  constructor(private readonly delayed: DelayedTransactionsService) {}

  @Get()
  @RequirePermission(SaleInvoiceAction.View, AbilitySubject.SaleInvoice)
  @ApiOperation({
    operationId: 'listObDelayedTransactions',
    summary: 'List delayed charges and credits.',
  })
  getList(@Query() query: GetDelayedTransactionsQueryDto) {
    return this.delayed.getList(query);
  }

  @Get(':id')
  @RequirePermission(SaleInvoiceAction.View, AbilitySubject.SaleInvoice)
  @ApiOperation({
    operationId: 'getObDelayedTransaction',
    summary: 'A delayed charge or credit with its lines.',
  })
  getOne(@Param('id', ParseIntPipe) id: number) {
    return this.delayed.getOne(id);
  }

  @Post()
  @RequirePermission(SaleInvoiceAction.Create, AbilitySubject.SaleInvoice)
  @ApiOperation({
    operationId: 'createObDelayedTransaction',
    summary: 'Create a delayed charge or credit (posts nothing).',
  })
  create(@Body() dto: DelayedTransactionDto) {
    return this.delayed.create(dto);
  }

  @Put(':id')
  @RequirePermission(SaleInvoiceAction.Edit, AbilitySubject.SaleInvoice)
  @ApiOperation({
    operationId: 'editObDelayedTransaction',
    summary: 'Edit an open delayed charge or credit.',
  })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DelayedTransactionDto,
  ) {
    return this.delayed.edit(id, dto);
  }

  @Delete(':id')
  @RequirePermission(SaleInvoiceAction.Delete, AbilitySubject.SaleInvoice)
  @ApiOperation({
    operationId: 'deleteObDelayedTransaction',
    summary: 'Delete an open delayed charge or credit.',
  })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.delayed.delete(id);
  }
}

/** Evenbooks B3: invoice create/edit that pulls in delayed charges/credits. */
@Controller('ob/sale-invoices')
@ApiTags('Evenbooks - Delayed charges and credits')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObDelayedInvoicesController {
  constructor(private readonly invoices: DelayedInvoicesService) {}

  @Post()
  @RequirePermission(SaleInvoiceAction.Create, AbilitySubject.SaleInvoice)
  @ApiBody({ type: CreateInvoiceWithDelayedDto })
  @ApiOperation({
    operationId: 'createObInvoiceWithDelayed',
    summary:
      'Create an invoice; delayed_transaction_ids adds those delayed charges/credits as lines.',
  })
  create(@Body() body: Record<string, any>) {
    return this.invoices.createInvoice(body);
  }

  @Put(':id')
  @RequirePermission(SaleInvoiceAction.Edit, AbilitySubject.SaleInvoice)
  @ApiBody({ type: EditInvoiceWithDelayedDto })
  @ApiOperation({
    operationId: 'editObInvoiceWithDelayed',
    summary:
      'Edit an invoice; delayed_transaction_ids adds more delayed charges/credits as lines.',
  })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Record<string, any>,
  ) {
    return this.invoices.editInvoice(id, body);
  }
}
