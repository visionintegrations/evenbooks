import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Allow,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { PURPOSE_TYPES, PurposeType } from '../mileage.utils';
import { TRIP_COLUMNS, TripColumn } from '../tripList.utils';

export class VehicleDto {
  @IsString()
  @MaxLength(100)
  @ApiProperty({ example: 'Delivery van' })
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @ApiPropertyOptional()
  description?: string | null;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ default: true })
  active?: boolean;
}

export class VehiclesQueryDto {
  @IsOptional()
  @IsIn(['active', 'inactive', 'all'])
  @ApiPropertyOptional({ enum: ['active', 'inactive', 'all'] })
  status?: 'active' | 'inactive' | 'all';
}

export class TripDto {
  @IsDateString()
  @ApiProperty({ example: '2026-03-01' })
  tripDate: string;

  @ToNumber()
  @IsInt()
  @ApiProperty()
  vehicleId: number;

  /** Checked by the service (TRIP_MILES_INVALID): more than 0, at most 2 decimals. */
  @Allow()
  @ApiProperty({ example: 120, description: 'Miles, more than 0, 2 decimals' })
  miles: number | string;

  @IsIn(PURPOSE_TYPES)
  @ApiProperty({ enum: PURPOSE_TYPES })
  purposeType: PurposeType;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @ApiPropertyOptional()
  purpose?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  startPlace?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  endPlace?: string | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  customerId?: number | null;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    default: false,
    description:
      'Bill the trip to the customer (stored; invoicing trips comes in a later slice)',
  })
  billable?: boolean;
}

export class TripsQueryDto {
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
  vehicleId?: number;

  @IsOptional()
  @IsIn(PURPOSE_TYPES)
  @ApiPropertyOptional({ enum: PURPOSE_TYPES })
  purposeType?: PurposeType;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  customerId?: number;

  @IsOptional()
  @IsIn(TRIP_COLUMNS)
  @ApiPropertyOptional({ enum: TRIP_COLUMNS })
  sort?: TripColumn;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  direction?: 'asc' | 'desc';

  /** Checked by the service (TRIP_FILTER_INVALID). */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  @ApiPropertyOptional({
    description:
      'JSON: {"<column>": {"value": ""} or {"from": "", "to": ""}}, applied to all trips before paging',
    example: '{"miles":{"from":"10"}}',
  })
  columnFilters?: string;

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
  @Max(500)
  @ApiPropertyOptional()
  pageSize?: number;
}

export class MileageRateDto {
  @IsDateString()
  @ApiProperty({ example: '2026-01-01' })
  effectiveFrom: string;

  /** Checked by the service (MILEAGE_RATE_INVALID): more than 0, at most 4 decimals. */
  @Allow()
  @ApiProperty({ example: 0.7 })
  ratePerMile: number | string;
}

export class MileageDeductionQueryDto {
  @IsDateString()
  @ApiProperty({ example: '2026-01-01' })
  fromDate: string;

  @IsDateString()
  @ApiProperty({ example: '2026-12-31' })
  toDate: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  vehicleId?: number;
}

export class MileageSettingsDto {
  /** Checked by the service (MILEAGE_RATE_INVALID): more than 0, at most 4 decimals; null clears it. */
  @Allow()
  @ApiPropertyOptional({ example: 0.8, nullable: true })
  billableRatePerMile?: number | string | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ nullable: true })
  billableIncomeAccountId?: number | null;
}
