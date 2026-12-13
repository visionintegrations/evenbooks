import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CustomerAction } from '@/modules/Customers/types/Customers.types';
import { StatementsService } from './Statements.service';
import { StatementsPdfService } from './StatementsPdf.service';
import {
  CreateStatementsDto,
  ListStatementsQueryDto,
  StatementQueryDto,
  StatementRecipientsQueryDto,
} from './dtos/Statement.dto';

const sendPdf = (res: Response, buffer: Buffer, name: string) => {
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Length': buffer.length,
    'Content-Disposition': `inline; filename="${name}.pdf"`,
  });
  res.send(buffer);
};

/** Evenbooks B3: customer statements. */
@Controller('ob')
@ApiTags('Evenbooks - Statements')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObStatementsController {
  constructor(
    private readonly statements: StatementsService,
    private readonly pdf: StatementsPdfService,
  ) {}

  @Get('customers/:id/statement')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  @ApiOperation({
    operationId: 'getObCustomerStatement',
    summary:
      'Preview a customer statement (balance forward, open item or transaction).',
  })
  preview(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: StatementQueryDto,
  ) {
    return this.statements.preview(id, query);
  }

  @Get('customers/:id/statement/pdf')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  @ApiProduces('application/pdf')
  @ApiOperation({
    operationId: 'getObCustomerStatementPdf',
    summary: 'Customer statement as PDF.',
  })
  async previewPdf(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: StatementQueryDto,
    @Res() res: Response,
  ) {
    const st = await this.statements.preview(id, query);
    sendPdf(res, await this.pdf.pdf(st), `statement-${id}`);
  }

  @Get('statements/recipients')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  @ApiOperation({
    operationId: 'getObStatementRecipients',
    summary: 'Customers matching a statement filter, with their balance.',
  })
  recipients(@Query() query: StatementRecipientsQueryDto) {
    return this.statements.recipients(query);
  }

  @Post('statements')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  @ApiOperation({
    operationId: 'createObStatements',
    summary: 'Save statement records for the selected customers (non-posting).',
  })
  create(@Body() dto: CreateStatementsDto) {
    return this.statements.createStatements(dto);
  }

  @Get('statements')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  @ApiOperation({
    operationId: 'listObStatements',
    summary: 'Saved statement records.',
  })
  list(@Query() query: ListStatementsQueryDto) {
    return this.statements.list(query.customerId);
  }

  @Get('statements/:id')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  @ApiOperation({
    operationId: 'getObStatement',
    summary: 'A saved statement, recomputed from its parameters.',
  })
  getOne(@Param('id', ParseIntPipe) id: number) {
    return this.statements.getOne(id);
  }

  @Get('statements/:id/pdf')
  @RequirePermission(CustomerAction.View, AbilitySubject.Customer)
  @ApiProduces('application/pdf')
  @ApiOperation({
    operationId: 'getObStatementPdf',
    summary: 'A saved statement as PDF.',
  })
  async getPdf(@Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const st = await this.statements.getRecordStatement(id);
    sendPdf(res, await this.pdf.pdf(st), `statement-${id}`);
  }
}
