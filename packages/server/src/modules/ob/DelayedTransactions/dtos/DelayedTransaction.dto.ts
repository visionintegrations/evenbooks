import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CreateSaleInvoiceDto,
  EditSaleInvoiceDto,
} from '@/modules/SaleInvoices/dtos/SaleInvoice.dto';

export class DelayedTransactionLineDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Product/service id' })
  itemId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  description?: string;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiProperty({ example: 1 })
  quantity: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiProperty({
    example: 50,
    description: 'Positive rate; credits are negated on the invoice',
  })
  rate: number;
}

export class DelayedTransactionDto {
  @IsIn(['charge', 'credit'])
  @ApiProperty({ enum: ['charge', 'credit'] })
  type: 'charge' | 'credit';

  @ToNumber()
  @IsInt()
  @ApiProperty()
  customerId: number;

  @IsDateString()
  @ApiProperty({ example: '2026-12-01' })
  transactionDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional({ description: 'No.' })
  transactionNo?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  memo?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => DelayedTransactionLineDto)
  @ApiProperty({ type: [DelayedTransactionLineDto] })
  lines: DelayedTransactionLineDto[];
}

export class GetDelayedTransactionsQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  customerId?: number;

  @IsOptional()
  @IsIn(['charge', 'credit'])
  @ApiPropertyOptional({ enum: ['charge', 'credit'] })
  type?: 'charge' | 'credit';

  @IsOptional()
  @IsIn(['open', 'closed', 'all'])
  @ApiPropertyOptional({ enum: ['open', 'closed', 'all'] })
  status?: 'open' | 'closed' | 'all';

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({
    description: 'Only the delayed charges/credits added to this invoice',
  })
  invoiceId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @ApiPropertyOptional()
  page?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  @ApiPropertyOptional()
  pageSize?: number;
}

/** Evenbooks M7-3b: a billable charge picked in the invoice drawer. */
export class BillableChargePickDto {
  @ToNumber()
  @IsInt()
  @Min(1)
  @ApiProperty({ type: Number, description: 'Billable charge id' })
  id: number;

  @IsOptional()
  @ToNumber()
  @IsNumber()
  @Min(0)
  @Max(1000)
  @ApiPropertyOptional({
    type: Number,
    description: 'Markup percent (0-1000); the company default when left out',
  })
  markupPercent?: number;
}

export class CreateInvoiceWithDelayedDto extends CreateSaleInvoiceDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  @ApiPropertyOptional({
    type: [Number],
    description: 'Open delayed charges/credits to add to the invoice',
  })
  delayedTransactionIds?: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @ApiPropertyOptional({
    type: [Number],
    description:
      'Unbilled billable time activities to add to the invoice (one line each)',
  })
  timeActivityIds?: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => BillableChargePickDto)
  @ApiPropertyOptional({
    type: [BillableChargePickDto],
    description: 'Unbilled billable charges to add to the invoice (M7-3b)',
  })
  billableCharges?: BillableChargePickDto[];
}

export class EditInvoiceWithDelayedDto extends EditSaleInvoiceDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  @ApiPropertyOptional({
    type: [Number],
    description: 'More open delayed charges/credits to add to the invoice',
  })
  delayedTransactionIds?: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @ApiPropertyOptional({
    type: [Number],
    description: 'More unbilled billable time activities to add to the invoice',
  })
  timeActivityIds?: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => BillableChargePickDto)
  @ApiPropertyOptional({
    type: [BillableChargePickDto],
    description: 'Unbilled billable charges to add to the invoice (M7-3b)',
  })
  billableCharges?: BillableChargePickDto[];
}
