import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsDefined,
  IsInt,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/** One product line. The service checks the numbers (whole-unit change, money unit cost). */
export class ObInventoryAdjustmentLineDto {
  @ToNumber()
  @IsInt()
  @IsPositive()
  @ApiProperty({ description: 'Inventory product id' })
  itemId: number;

  @IsDefined()
  @ApiProperty({
    description:
      'Change in quantity on hand: a whole number, negative for a decrease. String or number.',
    example: '-3',
  })
  quantityChange: string | number;

  @IsOptional()
  @ApiPropertyOptional({
    description:
      'Unit cost of an increase (at most two decimals). Defaults to the product purchase cost. Ignored for decreases, which post at average cost.',
    example: '5.00',
  })
  unitCost?: string | number | null;
}

export class ObCreateInventoryAdjustmentDto {
  // strict: a real calendar day (2026-02-31 and 2026-13-01 are refused).
  @IsDateString({ strict: true })
  // A plain calendar day only: an offset or time could make the guarded day differ from the stored day.
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' })
  @ApiProperty({ example: '2026-12-10' })
  date: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  referenceNo?: string;

  @ToNumber()
  @IsInt()
  @IsPositive()
  @ApiProperty({
    description: 'Inventory adjustment account (e.g. Inventory Shrinkage)',
  })
  adjustmentAccountId: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @ApiPropertyOptional({ description: 'Memo; also the engine reason' })
  memo?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @IsPositive()
  @ApiPropertyOptional()
  branchId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @IsPositive()
  @ApiPropertyOptional()
  warehouseId?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ObInventoryAdjustmentLineDto)
  @ApiProperty({ type: [ObInventoryAdjustmentLineDto] })
  lines: ObInventoryAdjustmentLineDto[];
}
