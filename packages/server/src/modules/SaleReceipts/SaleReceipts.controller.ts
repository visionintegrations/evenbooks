import type { Knex } from 'knex';
import {
  Idempotent,
  IdempotencyTransaction,
} from '@/modules/Idempotency/Idempotency.decorator';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { SaleReceiptApplication } from './SaleReceiptApplication.service';
import {
  ApiExtraModels,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import {
  CreateSaleReceiptDto,
  EditSaleReceiptDto,
} from './dtos/SaleReceipt.dto';
import { GetSaleReceiptsQueryDto } from './dtos/GetSaleReceiptsQuery.dto';
import { SaleReceiptMailOptsDTO } from './types/SaleReceipts.types';
import { AcceptType } from '@/constants/accept-type';
import { Response } from 'express';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { SaleReceiptAction } from './types/SaleReceipts.types';
import { SaleReceiptResponseDto } from './dtos/SaleReceiptResponse.dto';
import { PaginatedResponseDto } from '@/common/dtos/PaginatedResults.dto';
import { SaleReceiptStateResponseDto } from './dtos/SaleReceiptState.dto';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import {
  BulkDeleteDto,
  ValidateBulkDeleteResponseDto,
} from '@/common/dtos/BulkDelete.dto';
import { SaleReceiptHtmlContentResponseDto } from './dtos/SaleReceiptHtmlResponse.dto';
import { SmsNotificationDetailsResponseDto } from '@/common/dtos/SmsNotificationDetailsResponse.dto';
import { SmsNotificationsFeatureGuard } from '../SMS/SmsNotificationsFeatureGuard';

@Controller('sale-receipts')
@ApiTags('Sale Receipts')
@ApiExtraModels(SaleReceiptResponseDto)
@ApiExtraModels(PaginatedResponseDto)
@ApiExtraModels(SaleReceiptStateResponseDto)
@ApiCommonHeaders()
@ApiExtraModels(ValidateBulkDeleteResponseDto)
@ApiExtraModels(SaleReceiptHtmlContentResponseDto)
@ApiExtraModels(SmsNotificationDetailsResponseDto)
@UseGuards(AuthorizationGuard, PermissionGuard)
export class SaleReceiptsController {
  constructor(private saleReceiptApplication: SaleReceiptApplication) {}

  @Post('validate-bulk-delete')
  @RequirePermission('Delete', AbilitySubject.SaleReceipt)
  @ApiOperation({
    summary:
      'Validates which sale receipts can be deleted and returns the results.',
  })
  @ApiResponse({
    status: 200,
    description:
      'Validation completed with counts and IDs of deletable and non-deletable sale receipts.',
    schema: {
      $ref: getSchemaPath(ValidateBulkDeleteResponseDto),
    },
  })
  validateBulkDeleteSaleReceipts(
    @Body() bulkDeleteDto: BulkDeleteDto,
  ): Promise<ValidateBulkDeleteResponseDto> {
    return this.saleReceiptApplication.validateBulkDeleteSaleReceipts(
      bulkDeleteDto.ids,
    );
  }

  @Post('bulk-delete')
  @RequirePermission('Delete', AbilitySubject.SaleReceipt)
  @ApiOperation({ summary: 'Deletes multiple sale receipts.' })
  @ApiResponse({
    status: 200,
    description: 'Sale receipts deleted successfully',
  })
  bulkDeleteSaleReceipts(@Body() bulkDeleteDto: BulkDeleteDto): Promise<void> {
    return this.saleReceiptApplication.bulkDeleteSaleReceipts(
      bulkDeleteDto.ids,
      { skipUndeletable: bulkDeleteDto.skipUndeletable ?? false },
    );
  }

  @Post()
  @Idempotent()
  @RequirePermission('Create', AbilitySubject.SaleReceipt)
  @ApiOperation({ summary: 'Create a new sale receipt.' })
  createSaleReceipt(
    @Body() saleReceiptDTO: CreateSaleReceiptDto,
    @IdempotencyTransaction() trx?: Knex.Transaction,
  ) {
    return this.saleReceiptApplication.createSaleReceipt(saleReceiptDTO, trx);
  }

  @Post(':id/mail')
  @RequirePermission('View', AbilitySubject.SaleReceipt)
  @HttpCode(200)
  @ApiOperation({ summary: 'Send the sale receipt mail.' })
  @ApiParam({
    name: 'id',
    required: true,
    type: Number,
    description: 'The sale receipt id',
  })
  sendSaleReceiptMail(
    @Param('id', ParseIntPipe) id: number,
    @Body() messageOpts: SaleReceiptMailOptsDTO,
  ) {
    return this.saleReceiptApplication.sendSaleReceiptMail(id, messageOpts);
  }

  @Get('state')
  @RequirePermission('View', AbilitySubject.SaleReceipt)
  @ApiOperation({ summary: 'Retrieves the sale receipt state.' })
  @ApiResponse({
    status: 200,
    description: 'The sale receipt has been retrieved.',
    schema: {
      $ref: getSchemaPath(SaleReceiptStateResponseDto),
    },
  })
  getSaleReceiptState() {
    return this.saleReceiptApplication.getSaleReceiptState();
  }

  @Get(':id/mail')
  @RequirePermission('View', AbilitySubject.SaleReceipt)
  @HttpCode(200)
  @ApiOperation({ summary: 'Retrieves the sale receipt mail.' })
  @ApiParam({
    name: 'id',
    required: true,
    type: Number,
    description: 'The sale receipt id',
  })
  getSaleReceiptMail(@Param('id', ParseIntPipe) id: number) {
    return this.saleReceiptApplication.getSaleReceiptMail(id);
  }

  @Post(':id/notify-by-sms')
  @UseGuards(AuthorizationGuard, PermissionGuard, SmsNotificationsFeatureGuard)
  @RequirePermission(SaleReceiptAction.NotifyBySms, AbilitySubject.SaleReceipt)
  @HttpCode(200)
  @ApiOperation({ summary: 'Notify the given sale receipt by SMS.' })
  @ApiResponse({
    status: 200,
    description: 'The sale receipt has been notified by SMS.',
  })
  @ApiParam({
    name: 'id',
    required: true,
    type: Number,
    description: 'The sale receipt id',
  })
  notifySaleReceiptBySms(@Param('id', ParseIntPipe) id: number) {
    return this.saleReceiptApplication.notifySaleReceiptBySms(id);
  }

  @Get(':id/sms-details')
  @UseGuards(AuthorizationGuard, PermissionGuard, SmsNotificationsFeatureGuard)
  @RequirePermission(SaleReceiptAction.View, AbilitySubject.SaleReceipt)
  @ApiOperation({ summary: 'Retrieves the sale receipt SMS details.' })
  @ApiResponse({
    status: 200,
    description: 'The sale receipt SMS details have been retrieved.',
    schema: { $ref: getSchemaPath(SmsNotificationDetailsResponseDto) },
  })
  @ApiParam({
    name: 'id',
    required: true,
    type: Number,
    description: 'The sale receipt id',
  })
  getSaleReceiptSmsDetails(@Param('id', ParseIntPipe) id: number) {
    return this.saleReceiptApplication.getSaleReceiptSmsDetails(id);
  }

  @Put(':id')
  @RequirePermission('Edit', AbilitySubject.SaleReceipt)
  @ApiOperation({ summary: 'Edit the given sale receipt.' })
  @ApiParam({
    name: 'id',
    required: true,
    type: Number,
    description: 'The sale receipt id',
  })
  editSaleReceipt(
    @Param('id', ParseIntPipe) id: number,
    @Body() saleReceiptDTO: EditSaleReceiptDto,
  ) {
    return this.saleReceiptApplication.editSaleReceipt(id, saleReceiptDTO);
  }

  @Get(':id')
  @RequirePermission('View', AbilitySubject.SaleReceipt)
  @ApiOperation({ summary: 'Retrieves the sale receipt details.' })
  @ApiResponse({
    status: 200,
    description: 'The sale receipt details have been successfully retrieved.',
    content: {
      'application/json': {
        schema: { $ref: getSchemaPath(SaleReceiptResponseDto) },
      },
      'application/json+html': {
        schema: { $ref: getSchemaPath(SaleReceiptHtmlContentResponseDto) },
      },
    },
  })
  @ApiResponse({ status: 404, description: 'The sale receipt not found.' })
  @ApiParam({
    name: 'id',
    required: true,
    type: Number,
    description: 'The sale receipt id',
  })
  async getSaleReceipt(
    @Param('id', ParseIntPipe) id: number,
    @Headers('accept') acceptHeader: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (acceptHeader?.includes(AcceptType.ApplicationPdf)) {
      const [pdfContent] =
        await this.saleReceiptApplication.getSaleReceiptPdf(id);

      res.set({
        'Content-Type': 'application/pdf',
        'Content-Length': pdfContent.length,
      });
      res.send(pdfContent);
    } else if (acceptHeader?.includes(AcceptType.ApplicationTextHtml)) {
      const htmlContent =
        await this.saleReceiptApplication.getSaleReceiptHtml(id);

      return { htmlContent };
    } else {
      return this.saleReceiptApplication.getSaleReceipt(id);
    }
  }

  @Get()
  @RequirePermission('View', AbilitySubject.SaleReceipt)
  @ApiOperation({ summary: 'Retrieves the sale receipts paginated list' })
  @ApiResponse({
    status: 200,
    description: '',
    schema: {
      allOf: [
        { $ref: getSchemaPath(PaginatedResponseDto) },
        {
          properties: {
            data: {
              type: 'array',
              items: { $ref: getSchemaPath(SaleReceiptResponseDto) },
            },
          },
        },
      ],
    },
  })
  getSaleReceipts(@Query() filterDTO: GetSaleReceiptsQueryDto) {
    return this.saleReceiptApplication.getSaleReceipts(filterDTO);
  }

  @Delete(':id')
  @RequirePermission('Delete', AbilitySubject.SaleReceipt)
  @ApiOperation({ summary: 'Delete the given sale receipt.' })
  @ApiParam({
    name: 'id',
    required: true,
    type: Number,
    description: 'The sale receipt id',
  })
  deleteSaleReceipt(@Param('id', ParseIntPipe) id: number) {
    return this.saleReceiptApplication.deleteSaleReceipt(id);
  }

  @Post(':id/close')
  @RequirePermission('Edit', AbilitySubject.SaleReceipt)
  @ApiOperation({ summary: 'Close the given sale receipt.' })
  @ApiParam({
    name: 'id',
    required: true,
    type: Number,
    description: 'The sale receipt id',
  })
  closeSaleReceipt(@Param('id', ParseIntPipe) id: number) {
    return this.saleReceiptApplication.closeSaleReceipt(id);
  }
}
