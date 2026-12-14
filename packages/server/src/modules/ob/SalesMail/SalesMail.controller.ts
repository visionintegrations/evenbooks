import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Ability } from '@casl/ability';
import { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermissions } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CustomerAction } from '@/modules/Customers/types/Customers.types';
import { SaleInvoiceAction } from '@/modules/SaleInvoices/SaleInvoice.types';
import { PaymentReceiveAction } from '@/modules/PaymentReceived/types/PaymentReceived.types';
import { SalesMailService } from './SalesMail.service';
import { StatementMailService } from './StatementMail.service';
import { SendStatementMailDto, SentMailsQueryDto } from './dtos/SalesMail.dto';
import { parseDocIds } from './SalesMail.rules';
import { assertCanViewSentMails } from './SalesMail.permissions';

type AbilityRequest = Request & { ability?: Ability };

const VIEW_CUSTOMER = {
  ability: CustomerAction.View,
  subject: AbilitySubject.Customer,
};
/** Same rights as saving a B3 statement: it exposes invoice and payment detail and writes to the customer. */
const SEND_STATEMENT = [
  VIEW_CUSTOMER,
  { ability: SaleInvoiceAction.View, subject: AbilitySubject.SaleInvoice },
  {
    ability: PaymentReceiveAction.View,
    subject: AbilitySubject.PaymentReceive,
  },
  { ability: CustomerAction.Edit, subject: AbilitySubject.Customer },
];

/** Evenbooks M8 P3: send and print support (see docs/evenbooks/design/m8-p3-send-print.md). */
@Controller('ob')
@ApiTags('Evenbooks - Send and print')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObSalesMailController {
  constructor(
    private readonly salesMail: SalesMailService,
    private readonly statementMail: StatementMailService,
  ) {}

  @Get('mail/status')
  @ApiOperation({
    operationId: 'getObMailStatus',
    summary: 'Whether outgoing email (SMTP) is configured on this server.',
  })
  status() {
    return { configured: this.salesMail.isConfigured() };
  }

  /** Guarded per document type (the matching view ability), checked in the handler. */
  @Get('sent-mails')
  @ApiOperation({
    operationId: 'listObSentMails',
    summary: 'Latest email sent for each of the given documents.',
  })
  sentMails(@Query() query: SentMailsQueryDto, @Req() req: AbilityRequest) {
    const docType = assertCanViewSentMails(query.docType, req.ability);
    return this.salesMail.latest(docType, parseDocIds(query.docIds));
  }

  @Post('customers/:id/statement/mail')
  @HttpCode(200)
  @RequirePermissions(...SEND_STATEMENT)
  @ApiOperation({
    operationId: 'sendObCustomerStatementMail',
    summary: 'Email a customer statement, with its PDF attached.',
  })
  sendStatement(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SendStatementMailDto,
  ) {
    return this.statementMail.send(id, dto);
  }
}
