import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { parseBoolean } from '@/utils/parse-boolean';
import { ADJUSTMENT_REASONS, FILING_FREQUENCIES } from '../SalesTax.utils';

export class CreateTaxAgencyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiProperty()
  name: string;

  @IsIn(FILING_FREQUENCIES)
  @ApiProperty({ enum: FILING_FREQUENCIES })
  filingFrequency: 'monthly' | 'quarterly' | 'annual';

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({
    description: 'First day of the first filing period (1st of a month)',
  })
  startDate?: string;

  @IsOptional()
  @IsIn(['accrual', 'cash'])
  @ApiPropertyOptional({ enum: ['accrual', 'cash'] })
  reportingMethod?: 'accrual' | 'cash';

  @IsOptional()
  @IsString()
  @MaxLength(50)
  @ApiPropertyOptional()
  registrationNumber?: string;
}

export class EditTaxAgencyDto extends CreateTaxAgencyDto {
  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  active?: boolean;
}

export class AssignRateAgencyDto {
  @ValidateIf((o) => o.agencyId !== null)
  @ToNumber()
  @IsInt()
  @ApiProperty({
    nullable: true,
    description: 'Agency id, or null to unassign',
  })
  agencyId: number | null;
}

export class CreateCombinedRateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @ApiProperty()
  name: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @ApiProperty()
  code: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  description?: string;

  @IsArray()
  @ArrayMinSize(2)
  @IsInt({ each: true })
  @ApiProperty({ type: [Number], description: 'Component tax rate ids' })
  componentIds: number[];
}

export class EditCombinedRateDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @ApiPropertyOptional()
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @ApiPropertyOptional()
  code?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  componentIds?: number[];
}

export class LiabilityQueryDto {
  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  toDate?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  agencyId?: number;

  @IsOptional()
  @IsIn(['accrual', 'cash'])
  @ApiPropertyOptional({ enum: ['accrual', 'cash'] })
  basis?: 'accrual' | 'cash';
}

export class PeriodsQueryDto {
  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  toDate?: string;
}

export class PeriodActionDto {
  @IsDateString()
  @ApiProperty({ example: '2026-10-01' })
  periodStart: string;
}

export class CreateTaxPaymentDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  agencyId: number;

  @IsDateString()
  @ApiProperty({ description: 'Start of the filing period paid' })
  periodStart: string;

  @IsDateString()
  @ApiProperty()
  paymentDate: string;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 2 })
  @ApiProperty()
  amount: number;

  @ToNumber()
  @IsInt()
  @ApiProperty({ description: 'Bank or cash account paid from' })
  bankAccountId: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  referenceNo?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  memo?: string;

  @IsOptional()
  @Transform(({ value }) => parseBoolean(value, false))
  @IsBoolean()
  @ApiPropertyOptional({ description: 'Also file the period' })
  fileReturn?: boolean;
}

export class CreateTaxAdjustmentDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  agencyId: number;

  @IsDateString()
  @ApiProperty()
  periodStart: string;

  @IsDateString()
  @ApiProperty()
  adjustmentDate: string;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 2 })
  @ApiProperty({ description: '+ increases tax owed, - decreases it' })
  amount: number;

  @ToNumber()
  @IsInt()
  @ApiProperty({ description: 'Income or expense account' })
  accountId: number;

  @IsIn(ADJUSTMENT_REASONS as unknown as string[])
  @ApiProperty({ enum: ADJUSTMENT_REASONS })
  reason: (typeof ADJUSTMENT_REASONS)[number];

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  memo?: string;
}

export class GetTaxPaymentsQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  agencyId?: number;

  @IsOptional()
  @IsIn(['payment', 'adjustment'])
  @ApiPropertyOptional({ enum: ['payment', 'adjustment'] })
  type?: 'payment' | 'adjustment';

  @IsOptional()
  @Transform(({ value }) => parseBoolean(value, true))
  @IsBoolean()
  @ApiPropertyOptional()
  includeVoided?: boolean;
}

export class VoidTaxPaymentDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  reason?: string;
}
