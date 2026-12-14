import {
  Body,
  Controller,
  ForbiddenException,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { Knex } from 'knex';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CreditNoteAction } from '@/modules/CreditNotes/types/CreditNotes.types';
import { VendorCreditAction } from '@/modules/VendorCredit/types/VendorCredit.types';
import { PaymentReceiveAction } from '@/modules/PaymentReceived/types/PaymentReceived.types';
import { IPaymentMadeAction } from '@/modules/BillPayments/types/BillPayments.types';
import {
  Idempotent,
  IdempotencyTransaction,
} from '@/modules/Idempotency/Idempotency.decorator';
import { CreditApplicationsService } from './CreditApplications.service';
import {
  PayBillsWithCreditsDto,
  ReceivePaymentWithCreditsDto,
} from './dtos/CreditApplications.dto';

const requireAbility = (req: Request, ability: string, subject: string) => {
  if (!(req as any).ability?.can(ability, subject)) {
    throw new ForbiddenException(
      `You do not have permission to ${ability.toLowerCase()} ${subject}`,
    );
  }
};

/** Evenbooks P4b (D5): credits applied together with the payment, in one transaction. */
@Controller('ob')
@ApiTags('Evenbooks - Credit applications')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObCreditApplicationsController {
  constructor(private readonly credits: CreditApplicationsService) {}

  @Post('receive-payment')
  @Idempotent()
  @RequirePermission(PaymentReceiveAction.Create, AbilitySubject.PaymentReceive)
  @ApiOperation({
    summary:
      'Receive a payment and apply credit memos / unapplied payments atomically.',
  })
  receivePayment(
    @Body() dto: ReceivePaymentWithCreditsDto,
    @Req() req: Request,
    @IdempotencyTransaction() trx?: Knex.Transaction,
  ) {
    // Applying a credit memo edits it; applying an unapplied payment edits that payment.
    if (dto.creditMemos?.length) {
      requireAbility(req, CreditNoteAction.Edit, AbilitySubject.CreditNote);
    }
    if (dto.unappliedPayments?.length) {
      requireAbility(
        req,
        PaymentReceiveAction.Edit,
        AbilitySubject.PaymentReceive,
      );
    }
    return this.credits.receivePayment(dto, trx);
  }

  @Post('pay-bills')
  @Idempotent()
  @RequirePermission(IPaymentMadeAction.Create, AbilitySubject.PaymentMade)
  @ApiOperation({
    summary: 'Pay bills and apply vendor credits atomically.',
  })
  payBills(
    @Body() dto: PayBillsWithCreditsDto,
    @Req() req: Request,
    @IdempotencyTransaction() trx?: Knex.Transaction,
  ) {
    if (dto.vendorCredits?.length) {
      requireAbility(req, VendorCreditAction.Edit, AbilitySubject.VendorCredit);
    }
    return this.credits.payBills(dto, trx);
  }
}
