import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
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
  Min,
  ValidateNested,
} from 'class-validator';
import { CSV_DATE_FORMATS, CsvDateFormat } from '../parsers/types';

export class CsvMappingDto {
  @IsString()
  @IsNotEmpty()
  @ApiProperty()
  dateColumn: string;

  @IsString()
  @IsNotEmpty()
  @ApiProperty()
  descriptionColumn: string;

  @IsIn(['single', 'debit_credit'])
  @ApiProperty({ enum: ['single', 'debit_credit'] })
  amountMode: 'single' | 'debit_credit';

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  amountColumn?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  debitColumn?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  creditColumn?: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ description: 'Money out is shown as positive' })
  negate?: boolean;

  @IsIn(CSV_DATE_FORMATS)
  @ApiProperty({ enum: CSV_DATE_FORMATS })
  dateFormat: CsvDateFormat;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  payeeColumn?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  referenceColumn?: string;
}

export class ImportStatementDto {
  @ToNumber()
  @IsInt()
  @ApiProperty({ description: 'Bank, cash or credit card account' })
  accountId: number;

  @IsString()
  @ApiProperty({ description: 'File content as text (max 5 MB)' })
  content: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  fileName?: string;

  @IsOptional()
  @IsIn(['ofx', 'csv'])
  @ApiPropertyOptional({ enum: ['ofx', 'csv'] })
  format?: 'ofx' | 'csv';

  @IsOptional()
  @ValidateNested()
  @Type(() => CsvMappingDto)
  @ApiPropertyOptional({ type: CsvMappingDto })
  csv?: CsvMappingDto;
}

export class PostingLineDto {
  @ToNumber()
  @IsInt()
  @ApiProperty({ description: 'Category account' })
  accountId: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiProperty({
    description: 'Amount; the lines must add up to the bank amount',
  })
  amount: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  description?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'A2 Class option id' })
  classId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'A2 Location option id' })
  locationId?: number;
}

export class AddBankLineDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({
    description: 'Payee (vendor, customer or other contact)',
  })
  payeeId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Category (when not split)' })
  accountId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  classId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  locationId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @ApiPropertyOptional()
  memo?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PostingLineDto)
  @ApiPropertyOptional({ type: [PostingLineDto], description: 'Split lines' })
  lines?: PostingLineDto[];
}

export class TransferBankLineDto {
  @ToNumber()
  @IsInt()
  @ApiProperty({ description: 'Transferred to (money out) / from (money in)' })
  accountId: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @ApiPropertyOptional()
  memo?: string;
}

export class MatchEntryDto {
  @IsString()
  @IsNotEmpty()
  @ApiProperty({ example: 'BankDeposit' })
  referenceType: string;

  @ToNumber()
  @IsInt()
  @ApiProperty()
  referenceId: number;
}

export class MatchBankLineDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => MatchEntryDto)
  @ApiProperty({ type: [MatchEntryDto] })
  matches: MatchEntryDto[];
}

export class BankLineIdsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @Type(() => Number)
  @ApiProperty({ type: [Number] })
  ids: number[];
}

export class ListBankFeedImportsQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({ description: 'Only imports of this bank account' })
  accountId?: number;
}

export class GetBankFeedQueryDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  accountId: number;

  @IsOptional()
  @IsIn(['review', 'categorized', 'excluded'])
  @ApiPropertyOptional({ enum: ['review', 'categorized', 'excluded'] })
  status?: 'review' | 'categorized' | 'excluded';
}

export class RuleSplitDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  accountId: number;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 4 })
  @ApiPropertyOptional()
  percent?: number;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiPropertyOptional({
    description: 'Fixed amount; leave empty on the one remainder line',
  })
  amount?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  description?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  classId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  locationId?: number;
}

export class BankRuleSettingsDto {
  @IsIn(['assign', 'exclude'])
  @ApiProperty({ enum: ['assign', 'exclude'] })
  action: 'assign' | 'exclude';

  @IsBoolean()
  @ApiProperty({
    description: 'Post matching lines on import without review',
  })
  autoAdd: boolean;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  payeeId?: number | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  classId?: number | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  locationId?: number | null;

  @IsIn(['none', 'percent', 'amount'])
  @ApiProperty({ enum: ['none', 'percent', 'amount'] })
  splitMode: 'none' | 'percent' | 'amount';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => RuleSplitDto)
  @ApiPropertyOptional({ type: [RuleSplitDto] })
  splits?: RuleSplitDto[];
}

export class RuleConditionDto {
  @IsIn(['description', 'payee', 'amount'])
  @ApiProperty({ enum: ['description', 'payee', 'amount'] })
  field: string;

  @IsIn([
    'contains',
    'not_contains',
    'equals',
    'equal',
    'bigger',
    'bigger_or_equal',
    'smaller',
    'smaller_or_equal',
  ])
  @ApiProperty()
  comparator: string;

  @IsString()
  @ApiProperty()
  value: string;
}

export class TestBankRuleDto {
  @IsIn(['and', 'or'])
  @ApiProperty({ enum: ['and', 'or'] })
  conditionsType: 'and' | 'or';

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RuleConditionDto)
  @ApiProperty({ type: [RuleConditionDto] })
  conditions: RuleConditionDto[];

  @IsIn(['deposit', 'withdrawal'])
  @ApiProperty({ enum: ['deposit', 'withdrawal'] })
  applyIfTransactionType: 'deposit' | 'withdrawal';

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Bank account; all accounts when empty' })
  applyIfAccountId?: number;
}

export class ReconcileAdjustmentDto {
  @IsDateString()
  @ApiProperty()
  date: string;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiPropertyOptional()
  serviceCharge?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  serviceChargeAccountId?: number;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiPropertyOptional()
  interestEarned?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  interestAccountId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  classId?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  locationId?: number;
}
