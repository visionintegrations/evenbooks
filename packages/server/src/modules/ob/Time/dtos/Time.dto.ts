import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { parseBoolean } from '@/utils/parse-boolean';
import { WORKER_TYPES, WorkerType } from '../time.utils';

const CLOCK = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** Fields shared by a single time activity and a weekly timesheet row. */
export class TimeAttributesDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({
    description: 'Customer id (taken from the project when omitted)',
  })
  customerId?: number | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  projectId?: number | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Service or non-inventory item' })
  itemId?: number | null;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  billable?: boolean;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(9999999999)
  @ApiPropertyOptional({ description: 'Bill rate per hour' })
  billRate?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @ApiPropertyOptional()
  description?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ApiPropertyOptional({
    description: 'Class/Location tags, as on invoice lines',
  })
  trackingCategories?: unknown[] | null;
}

export class TimeActivityDto extends TimeAttributesDto {
  @IsIn(WORKER_TYPES)
  @ApiProperty({ enum: WORKER_TYPES })
  workerType: WorkerType;

  @ToNumber()
  @IsInt()
  @ApiProperty()
  workerId: number;

  @IsDateString()
  @ApiProperty({ example: '2026-03-02' })
  date: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(1440)
  @ApiPropertyOptional({
    description: 'Duration in minutes (when no start/end time)',
  })
  minutes?: number;

  @IsOptional()
  @Matches(CLOCK)
  @ApiPropertyOptional({ example: '08:00' })
  startTime?: string | null;

  @IsOptional()
  @Matches(CLOCK)
  @ApiPropertyOptional({ example: '16:30' })
  endTime?: string | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(0)
  @Max(1440)
  @ApiPropertyOptional()
  breakMinutes?: number | null;
}

export class EditTimeActivityDto extends TimeActivityDto {}

export class TimeActivitiesQueryDto {
  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  from?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  to?: string;

  @IsOptional()
  @IsIn(WORKER_TYPES)
  @ApiPropertyOptional({ enum: WORKER_TYPES })
  workerType?: WorkerType;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  workerId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  customerId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  projectId?: number;

  @IsOptional()
  @Transform(({ value }) => parseBoolean(value, undefined as any))
  @IsBoolean()
  @ApiPropertyOptional()
  billable?: boolean;

  @IsOptional()
  @IsIn(['unbilled', 'billed'])
  @ApiPropertyOptional({ enum: ['unbilled', 'billed'] })
  status?: 'unbilled' | 'billed';

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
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
  @Max(500)
  @ApiPropertyOptional()
  pageSize?: number;
}

export class TimesheetQueryDto {
  @IsIn(WORKER_TYPES)
  @ApiProperty({ enum: WORKER_TYPES })
  workerType: WorkerType;

  @ToNumber()
  @IsInt()
  @ApiProperty()
  workerId: number;

  @IsDateString()
  @ApiProperty({ description: 'Any date in the week', example: '2026-03-04' })
  weekOf: string;
}

export class TimesheetCellDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Saved time entry id' })
  id?: number | null;

  @IsDateString()
  @ApiProperty()
  date: string;

  @ToNumber()
  @IsInt()
  @Min(0)
  @Max(1440)
  @ApiProperty({ description: 'Minutes (0 clears the cell)' })
  minutes: number;
}

export class TimesheetRowDto extends TimeAttributesDto {
  @IsArray()
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => TimesheetCellDto)
  @ApiProperty({ type: [TimesheetCellDto] })
  cells: TimesheetCellDto[];
}

export class TimesheetDto extends TimesheetQueryDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TimesheetRowDto)
  @ApiProperty({ type: [TimesheetRowDto] })
  rows: TimesheetRowDto[];
}
