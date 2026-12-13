import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { ToNumber } from '@/common/decorators/Validators';
import {
  FREQUENCIES,
  RECURRING_TXN_TYPES,
  SCHEDULE_TYPES,
} from '../RecurringTransactions.types';

/** Evenbooks B4: a recurring template (QBO "Make recurring" header plus the transaction). */
export class RecurringTemplateDto {
  @ApiProperty({ example: 'Monthly rent' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiProperty({ enum: RECURRING_TXN_TYPES })
  @IsIn(RECURRING_TXN_TYPES as unknown as string[])
  txnType: string;

  @ApiProperty({ enum: SCHEDULE_TYPES })
  @IsIn(SCHEDULE_TYPES as unknown as string[])
  scheduleType: string;

  @ApiPropertyOptional({ enum: FREQUENCIES })
  @IsOptional()
  @IsIn(FREQUENCIES as unknown as string[])
  frequency?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  repeatInterval?: number;

  @ApiPropertyOptional({ example: '2027-01-01' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ description: 'End after N occurrences.' })
  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  maxOccurrences?: number;

  @ApiPropertyOptional({ description: 'Scheduled: create N days in advance.' })
  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(0)
  daysInAdvance?: number;

  @ApiPropertyOptional({ description: 'Reminder: remind N days before.' })
  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(0)
  remindDaysBefore?: number;

  @ApiProperty({
    description:
      "The transaction, exactly as the type's create endpoint takes it (e.g. POST /bills).",
  })
  @IsObject()
  payload: Record<string, any>;
}

export class UseRecurringTemplateDto {
  @ApiPropertyOptional({ description: 'Transaction date; default today.' })
  @IsOptional()
  @IsDateString()
  date?: string;
}

export class GetRecurringTemplatesQueryDto {
  @IsOptional()
  @IsIn(RECURRING_TXN_TYPES as unknown as string[])
  txnType?: string;

  @IsOptional()
  @IsIn(SCHEDULE_TYPES as unknown as string[])
  scheduleType?: string;

  @IsOptional()
  @IsIn(['active', 'paused', 'completed'])
  status?: string;
}
