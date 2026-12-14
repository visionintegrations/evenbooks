import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class SetFiscalYearDto {
  @ApiProperty({
    example: 4,
    description:
      'First month of the fiscal year, 1 (January) to 12 (December).',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  startMonth: number;
}

export class FiscalYearQueryDto {
  @ApiPropertyOptional({
    example: '2026-12-13',
    description: 'Reference date (YYYY-MM-DD); defaults to today.',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;
}

export class YearEndEquityQueryDto {
  @ApiProperty({
    example: '2026-12-31',
    description: 'Balance Sheet date (YYYY-MM-DD).',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  asOf: string;

  @ApiPropertyOptional({ enum: ['accrual', 'cash'], default: 'accrual' })
  @IsOptional()
  @IsIn(['accrual', 'cash'])
  accountingBasis?: 'accrual' | 'cash';

  @ApiPropertyOptional({
    type: [Number],
    description:
      'Limit to these branches, as the Balance Sheet branch filter does. Omit for the whole company.',
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === ''
      ? undefined
      : (Array.isArray(value) ? value : String(value).split(',')).map(Number),
  )
  @IsArray()
  @IsInt({ each: true })
  branchesIds?: number[];
}
