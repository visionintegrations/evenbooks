import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateNested,
} from 'class-validator';
import {
  BUDGET_INTERVALS,
  BUDGET_SUBDIVISIONS,
  BudgetInterval,
  BudgetSubdivision,
  MAX_GRID_CELLS,
} from '../budgetMath';

const toInt = ({ value }: { value: unknown }) =>
  value === undefined || value === null || value === ''
    ? undefined
    : Number(value);

export class CreateObBudgetDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(255)
  @ApiProperty()
  name!: string;

  @IsInt()
  @Min(1900)
  @Max(2999)
  @ApiProperty({ description: 'Calendar year in which the fiscal year starts' })
  fiscalYear!: number;

  @IsIn(BUDGET_INTERVALS)
  @ApiProperty({ enum: BUDGET_INTERVALS })
  interval!: BudgetInterval;

  @IsOptional()
  @IsIn(BUDGET_SUBDIVISIONS)
  @ApiPropertyOptional({ enum: BUDGET_SUBDIVISIONS, default: 'none' })
  subdivideBy?: BudgetSubdivision;

  @IsOptional()
  @IsInt()
  @Min(1900)
  @Max(2999)
  @ApiPropertyOptional({
    description:
      'Pre-fill with the actuals of the fiscal year starting in this year',
  })
  prefillYear?: number | null;

  @IsOptional()
  @IsIn(['accrual', 'cash'])
  @ApiPropertyOptional({ enum: ['accrual', 'cash'] })
  basis?: 'accrual' | 'cash';
}

export class EditObBudgetDto {
  @IsOptional()
  @IsNotEmpty()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  name?: string;

  @IsOptional()
  @IsIn(BUDGET_INTERVALS)
  @ApiPropertyOptional({ enum: BUDGET_INTERVALS })
  interval?: BudgetInterval;

  @IsOptional()
  @IsIn(BUDGET_SUBDIVISIONS)
  @ApiPropertyOptional({ enum: BUDGET_SUBDIVISIONS })
  subdivideBy?: BudgetSubdivision;
}

export class CopyObBudgetDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(255)
  @ApiProperty()
  name!: string;

  @IsOptional()
  @IsInt()
  @Min(1900)
  @Max(2999)
  @ApiPropertyOptional()
  fiscalYear?: number;
}

export class BudgetGridQueryDto {
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @ApiPropertyOptional()
  subdivisionId?: number;
}

export class BudgetGridCellDto {
  @IsInt()
  @ApiProperty()
  accountId!: number;

  @IsDateString()
  @ApiProperty({ description: 'First month of the period (YYYY-MM-01)' })
  period!: string;

  // Needs a validator: the global pipe (whitelist: true) strips undecorated
  // properties, which silently dropped every amount. The service parses it.
  @ValidateBy({
    name: 'isBudgetAmount',
    validator: {
      validate: (value: unknown) =>
        (typeof value === 'number' && Number.isFinite(value)) ||
        (typeof value === 'string' && value.length <= 32),
      defaultMessage: () => 'amount must be a number or a decimal string',
    },
  })
  @ApiProperty({ oneOf: [{ type: 'number' }, { type: 'string' }] })
  amount!: number | string;
}

export class SaveBudgetGridDto {
  @IsOptional()
  @IsInt()
  @ApiPropertyOptional({ nullable: true })
  subdivisionId?: number | null;

  @IsArray()
  @ArrayMaxSize(MAX_GRID_CELLS)
  @ValidateNested({ each: true })
  @Type(() => BudgetGridCellDto)
  @ApiProperty({ type: [BudgetGridCellDto] })
  cells!: BudgetGridCellDto[];
}

export class BudgetPrefillDto {
  @IsInt()
  @Min(1900)
  @Max(2999)
  @ApiProperty({ description: 'Fiscal year of the budget' })
  fiscalYear!: number;

  @IsInt()
  @Min(1900)
  @Max(2999)
  @ApiProperty({ description: 'Fiscal year whose actuals are copied' })
  sourceYear!: number;

  @IsOptional()
  @IsIn(BUDGET_SUBDIVISIONS)
  @ApiPropertyOptional({ enum: BUDGET_SUBDIVISIONS })
  subdivideBy?: BudgetSubdivision;

  @IsOptional()
  @IsIn(['accrual', 'cash'])
  @ApiPropertyOptional({ enum: ['accrual', 'cash'] })
  basis?: 'accrual' | 'cash';
}

export const BUDGET_REPORT_COLUMNS = [
  'total',
  'months',
  'quarters',
  'subdivision',
] as const;
export type BudgetReportColumns = (typeof BUDGET_REPORT_COLUMNS)[number];

export class BudgetReportQueryDto {
  @Transform(toInt)
  @IsInt()
  @ApiProperty()
  budgetId!: number;

  @IsOptional()
  @IsIn(BUDGET_REPORT_COLUMNS)
  @ApiPropertyOptional({ enum: BUDGET_REPORT_COLUMNS, default: 'total' })
  columns?: BudgetReportColumns;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  toDate?: string;

  @IsOptional()
  @IsIn(['accrual', 'cash'])
  @ApiPropertyOptional({ enum: ['accrual', 'cash'] })
  basis?: 'accrual' | 'cash';
}
