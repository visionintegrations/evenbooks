import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { END_TYPES, LIMITS, REPEATS } from '../ReportSchedules.types';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Evenbooks M7.4e: create body. */
export class CreateReportScheduleDto {
  @IsInt()
  @Min(1)
  @ApiProperty({ description: 'The saved (custom) report to email.' })
  savedReportId: number;

  @IsIn(REPEATS as unknown as string[])
  @ApiProperty({ enum: REPEATS })
  repeat: (typeof REPEATS)[number];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LIMITS.EVERY_N_MAX)
  @ApiPropertyOptional({
    default: 1,
    description: 'Every n days/weeks/months.',
  })
  everyN?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(6)
  @ApiPropertyOptional({ description: 'Weekly: 0 = Sunday ... 6 = Saturday.' })
  weekday?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  @ApiPropertyOptional({
    description: 'Monthly/semi-monthly day (31 = last day).',
  })
  dayOfMonth?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  @ApiPropertyOptional({ description: 'Semi-monthly second day.' })
  secondDay?: number;

  @IsOptional()
  @Matches(ISO_DATE)
  @ApiPropertyOptional({
    example: '2027-01-01',
    description: 'First send date (default today).',
  })
  startDate?: string;

  @IsOptional()
  @IsIn(END_TYPES as unknown as string[])
  @ApiPropertyOptional({ enum: END_TYPES, default: 'none' })
  endType?: (typeof END_TYPES)[number];

  @IsOptional()
  @Matches(ISO_DATE)
  @ApiPropertyOptional()
  endDate?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(LIMITS.END_AFTER_MAX)
  @ApiPropertyOptional({ description: 'End after n sent emails.' })
  endAfter?: number;

  @IsArray()
  @ArrayMaxSize(LIMITS.RECIPIENTS_PER_LIST)
  @IsString({ each: true })
  @ApiProperty({
    type: [String],
    description: 'Organization users, or addresses on an allowed domain.',
  })
  to: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIMITS.RECIPIENTS_PER_LIST)
  @IsString({ each: true })
  @ApiPropertyOptional({ type: [String] })
  cc?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(LIMITS.SUBJECT_LENGTH)
  @ApiPropertyOptional()
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(LIMITS.NOTE_LENGTH)
  @ApiPropertyOptional()
  note?: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ default: true })
  attachPdf?: boolean;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ default: false })
  attachXlsx?: boolean;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    default: false,
    description: 'Show the report in the email body.',
  })
  bodyTable?: boolean;
}

/** Edit body: every field optional; the stored schedule fills the rest. */
export class EditReportScheduleDto extends PartialType(
  CreateReportScheduleDto,
) {}

export class SendNowDto {
  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    default: false,
    description:
      'Send to the schedule recipients (owner or admin); otherwise to you only.',
  })
  toRecipients?: boolean;
}

export class RunDueDto {
  @IsOptional()
  @Matches(ISO_DATE)
  @ApiPropertyOptional({ example: '2027-01-01' })
  asOf?: string;
}

export class ReportScheduleSettingsDto {
  @IsArray()
  @ArrayMaxSize(LIMITS.ALLOWED_DOMAINS)
  @IsString({ each: true })
  @ApiProperty({ type: [String], example: ['firm.example'] })
  allowedDomains: string[];
}

export class ListReportSchedulesQueryDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  @ApiPropertyOptional()
  includeEnded?: string;
}

export class PreviewQueryDto {
  @IsOptional()
  @IsIn(['pdf', 'xlsx'])
  @ApiPropertyOptional({ enum: ['pdf', 'xlsx'], default: 'xlsx' })
  format?: 'pdf' | 'xlsx';

  @IsOptional()
  @Matches(ISO_DATE)
  @ApiPropertyOptional()
  asOf?: string;
}
