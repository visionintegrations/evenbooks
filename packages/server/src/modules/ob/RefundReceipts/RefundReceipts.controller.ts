import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { Knex } from 'knex';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import {
  RequirePermission,
  RequirePermissions,
} from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CreditNoteAction } from '@/modules/CreditNotes/types/CreditNotes.types';
import { SaleReceiptAction } from '@/modules/SaleReceipts/types/SaleReceipts.types';
import {
  Idempotent,
  IdempotencyTransaction,
} from '@/modules/Idempotency/Idempotency.decorator';
import { RefundReceiptsService } from './RefundReceipts.service';
import { PaymentDetailsService } from './PaymentDetails.service';
import {
  CreateRefundReceiptDto,
  EditRefundReceiptDto,
  PaymentDetailsDto,
  RefundReceiptsQueryDto,
  VoidRefundReceiptDto,
} from './dtos/RefundReceipt.dto';

const S = AbilitySubject.CreditNote;

/** Evenbooks P4b: refund receipts (a credit note and its full refund, as one document). */
@Controller('ob/refund-receipts')
@ApiTags('Evenbooks - Refund receipts')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObRefundReceiptsController {
  constructor(private readonly refundReceipts: RefundReceiptsService) {}

  @Post()
  @Idempotent()
  // A refund receipt is a credit memo plus a cash refund: it needs both rights.
  @RequirePermissions(
    { ability: CreditNoteAction.Create, subject: S },
    { ability: CreditNoteAction.Refund, subject: S },
  )
  @ApiOperation({
    summary: 'Create a refund receipt (credit and refund, both or neither).',
  })
  create(
    @Body() dto: CreateRefundReceiptDto,
    @IdempotencyTransaction() trx?: Knex.Transaction,
  ) {
    return this.refundReceipts.create(dto, trx);
  }

  @Get()
  @RequirePermission(CreditNoteAction.View, S)
  list(@Query() query: RefundReceiptsQueryDto) {
    return this.refundReceipts.list(query);
  }

  @Get(':id')
  @RequirePermission(CreditNoteAction.View, S)
  get(@Param('id', ParseIntPipe) id: number) {
    return this.refundReceipts.get(id);
  }

  @Patch(':id')
  @RequirePermission(CreditNoteAction.Edit, S)
  @ApiOperation({
    summary: 'Change the text fields of a refund receipt (never amounts).',
  })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditRefundReceiptDto,
    @Req() req: Request,
  ) {
    // The validation pipe strips unknown fields; refuse them instead (D3).
    return this.refundReceipts.edit(id, dto, Object.keys(req.body || {}));
  }

  @Post(':id/void')
  @RequirePermissions(
    { ability: CreditNoteAction.Delete, subject: S },
    { ability: CreditNoteAction.Refund, subject: S },
  )
  @ApiOperation({ summary: 'Void both halves of a refund receipt.' })
  void(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VoidRefundReceiptDto,
  ) {
    return this.refundReceipts.void(id, dto?.reason);
  }
}

/** The ability a payment-details read or write needs, by document type. */
export function paymentDetailsAbility(type: string, write: boolean) {
  return type === 'refund_receipt'
    ? {
        ability: write ? CreditNoteAction.Edit : CreditNoteAction.View,
        subject: AbilitySubject.CreditNote,
      }
    : {
        ability: write ? SaleReceiptAction.Edit : SaleReceiptAction.View,
        subject: AbilitySubject.SaleReceipt,
      };
}

/** Evenbooks P4b (D7): payment method and check no. of a sales receipt or refund receipt. */
@Controller('ob/payment-details')
@ApiTags('Evenbooks - Refund receipts')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard)
export class ObPaymentDetailsController {
  constructor(private readonly paymentDetails: PaymentDetailsService) {}

  private authorize(req: Request, type: string, write: boolean) {
    const { ability, subject } = paymentDetailsAbility(type, write);
    if (!(req as any).ability?.can(ability, subject)) {
      throw new ForbiddenException(
        `You do not have permission to ${ability.toLowerCase()} ${subject}`,
      );
    }
  }

  @Get(':type/:id')
  get(
    @Param('type') type: string,
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
  ) {
    this.authorize(req, type, false);
    return this.paymentDetails.get(type, id);
  }

  @Put(':type/:id')
  put(
    @Param('type') type: string,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PaymentDetailsDto,
    @Req() req: Request,
  ) {
    this.authorize(req, type, true);
    return this.paymentDetails.put(type, id, dto);
  }
}
