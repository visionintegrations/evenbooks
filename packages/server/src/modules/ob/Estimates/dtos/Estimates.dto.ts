import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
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
  ValidateNested,
} from 'class-validator';
import { parseBoolean } from '@/utils/parse-boolean';

const MANUAL_STATUSES = [
  'pending',
  'accepted',
  'rejected',
  'closed',
  'converted',
];

export class UpdateEstimateStatusDto {
  @IsIn(MANUAL_STATUSES)
  @ApiProperty({
    enum: MANUAL_STATUSES,
    description:
      "New status. 'converted' is set automatically and is rejected here.",
  })
  status: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional({ description: 'Accepted by (when status=accepted)' })
  acceptedBy?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ description: 'Accepted date (when status=accepted)' })
  acceptedDate?: string;
}

export class CreateAcceptanceLinkDto {
  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({
    description:
      'Link expiry date (end of day), 1 to 365 days from today. Default: 30 days from today.',
  })
  expiryDate?: string;
}

export class PublicAcceptEstimateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiProperty({ description: 'Name of the person accepting' })
  name: string;
}

export class UpdateEstimateMemoDto {
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  @ApiPropertyOptional({
    description:
      'Internal memo (never shown to the customer). Empty clears it.',
  })
  memo?: string;
}

export class PublicDeclineEstimateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @ApiProperty({ description: 'Name of the person declining' })
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @ApiPropertyOptional({ description: 'Reason for declining' })
  reason?: string;
}

export class ProgressInvoiceLineDto {
  @ToNumber()
  @IsInt()
  @Min(1)
  @ApiProperty({
    description: 'Estimate line index (1-based, as in the estimate entries)',
  })
  estimateEntryIndex: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @ApiProperty({ description: 'Amount to invoice for this line' })
  amount: number;
}

export class CreateProgressInvoiceDto {
  @IsIn(['percentage', 'lines', 'remaining'])
  @ApiProperty({ enum: ['percentage', 'lines', 'remaining'] })
  mode: 'percentage' | 'lines' | 'remaining';

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  @Max(100)
  @ApiPropertyOptional({
    description: 'Percentage of each line (mode=percentage)',
  })
  percentage?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProgressInvoiceLineDto)
  @ApiPropertyOptional({ type: [ProgressInvoiceLineDto] })
  lines?: ProgressInvoiceLineDto[];

  @IsDateString()
  @ApiProperty()
  invoiceDate: string;

  @IsDateString()
  @ApiProperty()
  dueDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional({
    description: 'Invoice number (auto-numbered if omitted)',
  })
  invoiceNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  referenceNo?: string;

  @IsOptional()
  @Transform(({ value }) =>
    value === undefined ? undefined : parseBoolean(value, false),
  )
  @IsBoolean()
  @ApiPropertyOptional({
    description: 'Deliver (post) the invoice. Default true.',
  })
  delivered?: boolean;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  invoiceMessage?: string;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 9 })
  @Min(0.000000001)
  @ApiPropertyOptional({
    description:
      'Exchange rate of a foreign-currency invoice (home per foreign). Default: the stored rate on or before the invoice date.',
  })
  exchangeRate?: number;
}
