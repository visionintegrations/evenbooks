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
  Req,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { BillAction } from '@/modules/Bills/Bills.types';
import { ExpenseAction } from '@/modules/Expenses/Expenses.types';
import { PurchaseOrdersService } from './PurchaseOrders.service';
import { PurchaseOrderReceiptsService } from './PurchaseOrderReceipts.service';
import {
  ClosePurchaseOrderDto,
  CreateBillWithPurchaseOrdersDto,
  CreateExpenseWithPurchaseOrdersDto,
  EditBillWithPurchaseOrdersDto,
  EditExpenseWithPurchaseOrdersDto,
  GetPurchaseOrdersQueryDto,
  OpenPurchaseOrdersQueryDto,
  PurchaseOrderDto,
} from './dtos/PurchaseOrder.dto';

/**
 * Receiving PO lines changes the purchase orders, so a bill/expense body that carries
 * `purchaseOrderLines` also needs the PO edit permission (PO endpoints use Bill rights).
 */
export function assertCanReceivePurchaseOrders(
  req: { ability?: { can: (a: string, s: string) => boolean } },
  body: Record<string, any>,
  changesExistingReceipts = false,
) {
  const lines = body?.purchaseOrderLines;
  const pulls = Array.isArray(lines) && lines.length > 0;
  if (!pulls && !changesExistingReceipts) return;
  if (!req?.ability?.can(BillAction.Edit, AbilitySubject.Bill)) {
    throw new ForbiddenException(
      'You do not have permission to receive purchase orders.',
    );
  }
}

/** Evenbooks M7-3c: purchase orders (non-posting). Uses the Bill permissions. */
@Controller('ob/purchase-orders')
@ApiTags('Evenbooks - Purchase orders')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObPurchaseOrdersController {
  constructor(private readonly purchaseOrders: PurchaseOrdersService) {}

  @Get()
  @RequirePermission(BillAction.View, AbilitySubject.Bill)
  @ApiOperation({
    operationId: 'listObPurchaseOrders',
    summary: 'List purchase orders.',
  })
  getList(@Query() query: GetPurchaseOrdersQueryDto) {
    return this.purchaseOrders.getList(query);
  }

  @Get(':id')
  @RequirePermission(BillAction.View, AbilitySubject.Bill)
  @ApiOperation({
    operationId: 'getObPurchaseOrder',
    summary: 'A purchase order with received amounts and linked documents.',
  })
  getOne(@Param('id', ParseIntPipe) id: number) {
    return this.purchaseOrders.getOne(id);
  }

  @Post()
  @RequirePermission(BillAction.Create, AbilitySubject.Bill)
  @ApiOperation({
    operationId: 'createObPurchaseOrder',
    summary: 'Create a purchase order (posts nothing).',
  })
  create(@Body() dto: PurchaseOrderDto) {
    return this.purchaseOrders.create(dto);
  }

  @Put(':id')
  @RequirePermission(BillAction.Edit, AbilitySubject.Bill)
  @ApiOperation({
    operationId: 'editObPurchaseOrder',
    summary: 'Edit a purchase order.',
  })
  edit(@Param('id', ParseIntPipe) id: number, @Body() dto: PurchaseOrderDto) {
    return this.purchaseOrders.edit(id, dto);
  }

  @Post(':id/close')
  @RequirePermission(BillAction.Edit, AbilitySubject.Bill)
  @ApiOperation({
    operationId: 'closeObPurchaseOrder',
    summary: 'Close a purchase order, or some of its lines, by hand.',
  })
  close(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ClosePurchaseOrderDto,
  ) {
    return this.purchaseOrders.setClosed(id, true, dto?.lineIds);
  }

  @Post(':id/reopen')
  @RequirePermission(BillAction.Edit, AbilitySubject.Bill)
  @ApiOperation({
    operationId: 'reopenObPurchaseOrder',
    summary: 'Re-open a purchase order, or some of its lines.',
  })
  reopen(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ClosePurchaseOrderDto,
  ) {
    return this.purchaseOrders.setClosed(id, false, dto?.lineIds);
  }

  @Delete(':id')
  @RequirePermission(BillAction.Delete, AbilitySubject.Bill)
  @ApiOperation({
    operationId: 'deleteObPurchaseOrder',
    summary: 'Delete a purchase order that has received nothing.',
  })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.purchaseOrders.delete(id);
  }
}

/** Evenbooks M7-3c: bill create/edit that receives purchase order lines. */
@Controller('ob/bills')
@ApiTags('Evenbooks - Purchase orders')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObPurchaseOrderBillsController {
  constructor(
    private readonly receipts: PurchaseOrderReceiptsService,
    private readonly purchaseOrders: PurchaseOrdersService,
  ) {}

  /** Edits that pull PO lines, or change/remove receipts already on the document, need PO rights. */
  private async guardEdit(
    req: any,
    type: 'bill' | 'expense',
    id: number,
    body: Record<string, any>,
  ) {
    if (req?.ability?.can(BillAction.Edit, AbilitySubject.Bill)) return;
    const changes = await this.receipts.editChangesReceipts(type, id, body);
    assertCanReceivePurchaseOrders(req, body, changes);
  }

  @Post()
  @RequirePermission(BillAction.Create, AbilitySubject.Bill)
  @ApiBody({ type: CreateBillWithPurchaseOrdersDto })
  @ApiOperation({
    operationId: 'createObBillWithPurchaseOrders',
    summary:
      'Create a bill; purchase_order_lines adds those purchase order lines to it.',
  })
  create(@Body() body: Record<string, any>, @Req() req: any) {
    assertCanReceivePurchaseOrders(req, body);
    return this.receipts.createBill(body);
  }

  @Put(':id')
  @RequirePermission(BillAction.Edit, AbilitySubject.Bill)
  @ApiBody({ type: EditBillWithPurchaseOrdersDto })
  @ApiOperation({
    operationId: 'editObBillWithPurchaseOrders',
    summary:
      'Edit a bill; purchase_order_lines adds more purchase order lines to it.',
  })
  async edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Record<string, any>,
    @Req() req: any,
  ) {
    await this.guardEdit(req, 'bill', id, body);
    return this.receipts.editBill(id, body);
  }

  @Get(':id/purchase-orders')
  @RequirePermission(BillAction.View, AbilitySubject.Bill)
  @ApiOperation({
    operationId: 'getObBillPurchaseOrders',
    summary: 'Purchase orders this bill received.',
  })
  linked(@Param('id', ParseIntPipe) id: number) {
    return this.purchaseOrders.linkedPurchaseOrders('bill', id);
  }
}

/** Evenbooks M7-3c: expense/check create/edit that receives purchase order lines. */
@Controller('ob/expenses')
@ApiTags('Evenbooks - Purchase orders')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObPurchaseOrderExpensesController {
  constructor(
    private readonly receipts: PurchaseOrderReceiptsService,
    private readonly purchaseOrders: PurchaseOrdersService,
  ) {}

  /** Edits that pull PO lines, or change/remove receipts already on the document, need PO rights. */
  private async guardEdit(
    req: any,
    type: 'bill' | 'expense',
    id: number,
    body: Record<string, any>,
  ) {
    if (req?.ability?.can(BillAction.Edit, AbilitySubject.Bill)) return;
    const changes = await this.receipts.editChangesReceipts(type, id, body);
    assertCanReceivePurchaseOrders(req, body, changes);
  }

  @Post()
  @RequirePermission(ExpenseAction.Create, AbilitySubject.Expense)
  @ApiBody({ type: CreateExpenseWithPurchaseOrdersDto })
  @ApiOperation({
    operationId: 'createObExpenseWithPurchaseOrders',
    summary:
      'Create an expense or check; purchase_order_lines adds those purchase order lines to it.',
  })
  create(@Body() body: Record<string, any>, @Req() req: any) {
    assertCanReceivePurchaseOrders(req, body);
    return this.receipts.createExpense(body);
  }

  @Put(':id')
  @RequirePermission(ExpenseAction.Edit, AbilitySubject.Expense)
  @ApiBody({ type: EditExpenseWithPurchaseOrdersDto })
  @ApiOperation({
    operationId: 'editObExpenseWithPurchaseOrders',
    summary:
      'Edit an expense or check; purchase_order_lines adds more purchase order lines to it.',
  })
  async edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Record<string, any>,
    @Req() req: any,
  ) {
    await this.guardEdit(req, 'expense', id, body);
    return this.receipts.editExpense(id, body);
  }

  @Get(':id/purchase-orders')
  @RequirePermission(ExpenseAction.View, AbilitySubject.Expense)
  @ApiOperation({
    operationId: 'getObExpensePurchaseOrders',
    summary:
      'Purchase orders this expense or check received (empty without purchase order view rights).',
  })
  linked(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    // PO endpoints use the Bill rights: an expense-only role sees no PO data.
    if (!req?.ability?.can(BillAction.View, AbilitySubject.Bill)) {
      return { data: [] };
    }
    return this.purchaseOrders.linkedPurchaseOrders('expense', id);
  }
}

/** Evenbooks M7-3c: Open Purchase Orders report. */
@Controller('ob/reports')
@ApiTags('Evenbooks - Purchase orders')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObPurchaseOrderReportsController {
  constructor(private readonly purchaseOrders: PurchaseOrdersService) {}

  @Get('open-purchase-orders')
  @RequirePermission(BillAction.View, AbilitySubject.Bill)
  @ApiOperation({
    operationId: 'getObOpenPurchaseOrdersReport',
    summary: 'Open purchase order lines with ordered, received and remaining.',
  })
  openPurchaseOrders(@Query() query: OpenPurchaseOrdersQueryDto) {
    return this.purchaseOrders.openPurchaseOrdersReport(query);
  }
}
