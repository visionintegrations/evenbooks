import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { parseBoolean } from '@/utils/parse-boolean';

const toIdArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const list = Array.isArray(value) ? value : String(value).split(',');
  return list.map((v) => Number(v));
};

const toStringArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  return (Array.isArray(value) ? value : String(value).split(',')).map(String);
};

/** Period, basis and Class/Location filters shared by the C3 reports. */
export class ObReportBaseQueryDto {
  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ example: '2026-01-01' })
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ example: '2026-12-31' })
  toDate?: string;

  @IsOptional()
  @IsIn(['accrual', 'cash'])
  @ApiPropertyOptional({ enum: ['accrual', 'cash'] })
  basis?: 'accrual' | 'cash';

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  classIds?: number[];

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  locationIds?: number[];

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  trackingOptionIds?: number[];

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  trackingUnassignedCategoryIds?: number[];

  @IsOptional()
  @IsIn(['active', 'all', 'nonzero'])
  @ApiPropertyOptional({ enum: ['active', 'all', 'nonzero'] })
  showRows?: 'active' | 'all' | 'nonzero';
}

export class TransactionReportQueryDto extends ObReportBaseQueryDto {
  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  accountIds?: number[];

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => parseBoolean(value, true))
  @ApiPropertyOptional({
    description: 'Include sub-accounts of account_ids (default true)',
  })
  includeSubaccounts?: boolean;

  @IsOptional()
  @IsIn(['pnl', 'balance_sheet', 'all'])
  @ApiPropertyOptional({ enum: ['pnl', 'balance_sheet', 'all'] })
  accountScope?: 'pnl' | 'balance_sheet' | 'all';

  @IsOptional()
  @Transform(toStringArray)
  @IsArray()
  @IsString({ each: true })
  @ApiPropertyOptional({
    type: [String],
    description: 'Engine account types, e.g. income',
  })
  accountTypes?: string[];

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({
    type: [Number],
    description: '0 = no contact of contact_kind',
  })
  contactIds?: number[];

  @IsOptional()
  @IsIn(['customer', 'vendor'])
  @ApiPropertyOptional({ enum: ['customer', 'vendor'] })
  contactKind?: 'customer' | 'vendor';

  @IsOptional()
  @Transform(toStringArray)
  @IsArray()
  @IsString({ each: true })
  @ApiPropertyOptional({
    type: [String],
    description: 'Ledger reference types, e.g. SaleInvoice',
  })
  transactionTypes?: string[];

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({
    type: [Number],
    description: 'Only lines tagged with these projects (0 = no project)',
  })
  projectIds?: number[];

  @IsOptional()
  @IsIn(['account', 'contact', 'none'])
  @ApiPropertyOptional({ enum: ['account', 'contact', 'none'] })
  groupBy?: 'account' | 'contact' | 'none';

  @IsOptional()
  @IsIn(['lines', 'transactions'])
  @ApiPropertyOptional({ enum: ['lines', 'transactions'] })
  layout?: 'lines' | 'transactions';

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => parseBoolean(value, false))
  @ApiPropertyOptional({
    description: 'Beginning balance row per account (needs from_date)',
  })
  openingBalance?: boolean;
}

export class ProfitLossByContactQueryDto extends ObReportBaseQueryDto {
  @IsOptional()
  @IsIn(['customer', 'vendor'])
  @ApiPropertyOptional({ enum: ['customer', 'vendor'] })
  contactKind?: 'customer' | 'vendor';
}

export class ContactSummaryQueryDto extends ObReportBaseQueryDto {
  @IsIn(['sales_by_customer', 'income_by_customer', 'expenses_by_vendor'])
  @ApiProperty({
    enum: ['sales_by_customer', 'income_by_customer', 'expenses_by_vendor'],
  })
  kind: 'sales_by_customer' | 'income_by_customer' | 'expenses_by_vendor';
}

export class OpenDocumentsQueryDto extends ObReportBaseQueryDto {
  @IsIn(['invoice', 'bill'])
  @ApiProperty({ enum: ['invoice', 'bill'] })
  type: 'invoice' | 'bill';

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  asDate?: string;

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => parseBoolean(value, false))
  @ApiPropertyOptional()
  overdueOnly?: boolean;

  @IsOptional()
  @IsIn(['contact', 'aging'])
  @ApiPropertyOptional({ enum: ['contact', 'aging'] })
  groupBy?: 'contact' | 'aging';

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  contactIds?: number[];
}

export class DocumentListQueryDto extends ObReportBaseQueryDto {
  @IsIn(['invoice', 'bill_payment'])
  @ApiProperty({ enum: ['invoice', 'bill_payment'] })
  type: 'invoice' | 'bill_payment';

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  contactIds?: number[];
}

export class SavedReportDto {
  @IsString()
  @MaxLength(100)
  @ApiProperty({ example: 'Monthly P&L' })
  name: string;

  @IsString()
  @ApiProperty({ example: 'profit-and-loss-by-month' })
  reportType: string;

  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({ type: Object })
  options?: Record<string, unknown>;

  /** Evenbooks M7.4d: report group (null = none) and visibility (default shared). */
  @IsOptional()
  @IsInt()
  @ApiPropertyOptional({ nullable: true })
  groupId?: number | null;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ default: true })
  shared?: boolean;
}

export class EditSavedReportDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  name?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  reportType?: string;

  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({ type: Object })
  options?: Record<string, unknown>;

  /** Evenbooks M7.4d: report group (null = none) and visibility (default shared). */
  @IsOptional()
  @IsInt()
  @ApiPropertyOptional({ nullable: true })
  groupId?: number | null;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ default: true })
  shared?: boolean;
}
