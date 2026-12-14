import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { PublicRoute } from '@/modules/Auth/guards/jwt.guard';
import { AuthThrottle } from '@/modules/App/AppThrottle.throttlers';
import { PublicPayInvoiceDto } from '../Payments/dtos/Payments.dto';
import { PublicInvoicesService } from './PublicInvoices.service';

/**
 * Evenbooks M7a: public invoice view, PDF and pay behind an `ObInvoice` share token. No auth: the
 * 256-bit token is the credential, and the strict "auth" throttler limits guessing.
 */
@Controller('ob/public')
@ApiTags('Evenbooks - Public invoices')
@PublicRoute()
@AuthThrottle()
export class ObPublicInvoicesController {
  constructor(private readonly invoices: PublicInvoicesService) {}

  @Get('invoices/:token')
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Customer view of an invoice shared by link.',
    operationId: 'obPublicInvoiceView',
  })
  view(@Param('token') token: string) {
    return this.invoices.view(token);
  }

  @Get('invoices/:token/pdf')
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'PDF of an invoice shared by link.',
    operationId: 'obPublicInvoicePdf',
  })
  async pdf(@Param('token') token: string, @Res() res: Response) {
    const [content, filename] = await this.invoices.pdfFile(token);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Length': content.length,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Referrer-Policy': 'no-referrer',
    });
    res.send(content);
  }

  @Post('invoices/:token/pay')
  @HttpCode(200)
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Start an online payment of an invoice shared by link.',
    operationId: 'obPublicInvoicePay',
  })
  pay(
    @Param('token') token: string,
    @Body() dto: PublicPayInvoiceDto,
    @Req() req: Request,
  ) {
    return this.invoices.pay(token, dto, req.ip ?? null);
  }

  @Get('payments/:publicRef')
  @ApiParam({ name: 'publicRef', type: 'string' })
  @ApiOperation({
    summary: 'Status of an online payment, for the return page.',
    operationId: 'obPublicPaymentStatus',
  })
  status(@Param('publicRef') publicRef: string) {
    return this.invoices.paymentStatus(publicRef);
  }
}
