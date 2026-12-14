import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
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
import { TrackingCategoryAssignmentDto } from '@/modules/TrackingCategories/dtos/TrackingCategory.dto';
import { CreateBillDto, EditBillDto } from '@/modules/Bills/dtos/Bill.dto';
import {
  CreateExpenseDto,
  EditExpenseDto,
} from '@/modules/Expenses/dtos/Expense.dto';

export class PurchaseOrderLineDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Existing line id (edit)' })
  id?: number;

  @IsOptional()
  @IsIn(['category', 'item'])
  @ApiPropertyOptional({ enum: ['category', 'item'] })
  lineType?: 'category' | 'item';

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Category line account' })
  accountId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Item line product/service' })
  itemId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  description?: string;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiPropertyOptional()
  quantity?: number;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiPropertyOptional()
  rate?: number;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiPropertyOptional({ description: 'Category line amount' })
  amount?: number;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  billable?: boolean;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  billableCustomerId?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TrackingCategoryAssignmentDto)
  @ApiPropertyOptional({ type: [TrackingCategoryAssignmentDto] })
  trackingCategories?: TrackingCategoryAssignmentDto[];
}

export class PurchaseOrderDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  vendorId: number;

  @IsDateString()
  @ApiProperty({ example: '2026-12-14' })
  poDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  @ApiPropertyOptional({
    description: 'Optional while automatic numbering is on',
  })
  poNumber?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  shipToCustomerId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @ApiPropertyOptional()
  shippingAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  shipVia?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  @ApiPropertyOptional()
  vendorMessage?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  @ApiPropertyOptional()
  memo?: string;

  @IsOptional()
  @ToNumber()
  @IsNumber()
  @ApiPropertyOptional()
  exchangeRate?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PurchaseOrderLineDto)
  @ApiProperty({ type: [PurchaseOrderLineDto] })
  lines: PurchaseOrderLineDto[];
}

export class ClosePurchaseOrderDto {
  @IsOptional()
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  @ApiPropertyOptional({
    type: [Number],
    description: 'Close/re-open only these lines',
  })
  lineIds?: number[];
}

export class GetPurchaseOrdersQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  vendorId?: number;

  @IsOptional()
  @IsIn(['open', 'closed'])
  status?: 'open' | 'closed';

  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}

export class OpenPurchaseOrdersQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  vendorId?: number;

  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;
}

export class ReceivePurchaseOrderLineDto {
  @ApiProperty()
  purchaseOrderLineId: number;

  @ApiPropertyOptional({
    description: 'Item lines: quantity to receive (default: what remains)',
  })
  quantity?: number;

  @ApiPropertyOptional({
    description: 'Category lines: amount to receive (default: what remains)',
  })
  amount?: number;
}

/** OpenAPI shape only: the wrapper validates the engine body with the engine's own DTO. */
export class CreateBillWithPurchaseOrdersDto extends CreateBillDto {
  @ApiPropertyOptional({ type: [ReceivePurchaseOrderLineDto] })
  purchaseOrderLines?: ReceivePurchaseOrderLineDto[];
}
export class EditBillWithPurchaseOrdersDto extends EditBillDto {
  @ApiPropertyOptional({ type: [ReceivePurchaseOrderLineDto] })
  purchaseOrderLines?: ReceivePurchaseOrderLineDto[];
}
export class CreateExpenseWithPurchaseOrdersDto extends CreateExpenseDto {
  @ApiPropertyOptional({ type: [ReceivePurchaseOrderLineDto] })
  purchaseOrderLines?: ReceivePurchaseOrderLineDto[];
}
export class EditExpenseWithPurchaseOrdersDto extends EditExpenseDto {
  @ApiPropertyOptional({ type: [ReceivePurchaseOrderLineDto] })
  purchaseOrderLines?: ReceivePurchaseOrderLineDto[];
}
