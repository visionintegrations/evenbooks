import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { parseBoolean } from '@/utils/parse-boolean';
import { TAX_EXEMPT_REASONS } from '../ObCustomers.utils';

export class CreatePaymentTermDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiProperty({ example: 'Net 45' })
  name: string;

  @IsOptional()
  @IsIn(['days', 'day_of_month'])
  @ApiPropertyOptional({ enum: ['days', 'day_of_month'], default: 'days' })
  type?: 'days' | 'day_of_month';

  @ValidateIf((o) => (o.type || 'days') === 'days')
  @ToNumber()
  @IsInt()
  @Min(0)
  @Max(3650)
  @ApiPropertyOptional({ description: 'Due in fixed number of days' })
  dueDays?: number;

  @ValidateIf((o) => o.type === 'day_of_month')
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(31)
  @ApiPropertyOptional({ description: 'Due by this day of the month' })
  dayOfMonth?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(0)
  @Max(31)
  @ApiPropertyOptional({
    description:
      'If the invoice date is fewer than this many days before the due day, the due date moves to the next month.',
  })
  dueNextMonthWithinDays?: number;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  active?: boolean;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ description: 'Company preferred invoice terms' })
  isDefault?: boolean;
}

export class EditPaymentTermDto extends CreatePaymentTermDto {}

export class GetPaymentTermsQueryDto {
  @IsOptional()
  @Transform(({ value }) => parseBoolean(value, false))
  @IsBoolean()
  active?: boolean;
}

export class DueDatePreviewQueryDto {
  @IsDateString()
  @ApiProperty({ example: '2026-01-15' })
  date: string;
}

export class EditCustomerProfileDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Default payment term; null clears it' })
  paymentTermId?: number | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({
    description: 'Parent customer (sub-customer); null makes it top level',
  })
  parentCustomerId?: number | null;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  billWithParent?: boolean;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  taxExempt?: boolean;

  @IsOptional()
  @IsIn(TAX_EXEMPT_REASONS as unknown as string[])
  @ApiPropertyOptional({ enum: TAX_EXEMPT_REASONS })
  taxExemptReason?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional({
    description: 'Exemption certificate number or details',
  })
  taxExemptionDetails?: string | null;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @ApiPropertyOptional({
    description: 'Credit limit (warning only); null clears it',
  })
  creditLimit?: number | null;
}

export class CreditCheckQueryDto {
  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  amount?: number;
}

export class RollupReportQueryDto {
  @IsOptional()
  @IsDateString()
  asDate?: string;

  @IsOptional()
  @Transform(({ value }) => parseBoolean(value, false))
  @IsBoolean()
  noneZero?: boolean;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  agingDaysBefore?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(12)
  agingPeriods?: number;
}
