import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/** JSON alternative to a multipart upload for the QuickBooks CSV import. */
export class QboImportBodyDto {
  @ApiProperty({
    required: false,
    description:
      'File content: CSV text (encoding utf8, the default) or a base64 xlsx/csv (encoding base64). Omit when uploading `file` as multipart.',
  })
  @IsOptional()
  @IsString()
  content?: string;

  @ApiProperty({ required: false, enum: ['utf8', 'base64'] })
  @IsOptional()
  @IsIn(['utf8', 'base64'])
  encoding?: 'utf8' | 'base64';

  @ApiProperty({
    required: false,
    description:
      'External-id source for idempotent re-imports: qbo or qbo-<name> (default qbo-csv).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  source?: string;

  @ApiProperty({
    required: false,
    description:
      'YYYY-MM-DD or MM/DD/YYYY. Required for invoices and bills: open items must be dated on or before it.',
  })
  @IsOptional()
  @IsString()
  conversionDate?: string;

  @ApiProperty({
    required: false,
    description:
      'Commit only: import the valid rows and skip rows with errors.',
  })
  @IsOptional()
  skipInvalid?: boolean | string;
}

export class OpeningBalanceLineDto {
  @ApiProperty({
    required: false,
    description: 'Account id (or give account_name).',
  })
  @IsOptional()
  @IsNumber()
  accountId?: number;

  @ApiProperty({
    required: false,
    description: 'Account full name, e.g. "Vehicles:Truck".',
  })
  @IsOptional()
  @IsString()
  accountName?: string;

  @ApiProperty({ required: false, example: 1000 })
  @IsOptional()
  @IsNumber()
  debit?: number;

  @ApiProperty({ required: false, example: 0 })
  @IsOptional()
  @IsNumber()
  credit?: number;
}

export class OpeningBalancesDto {
  @ApiProperty({
    example: '2025-12-31',
    description:
      'The last day of the books in QuickBooks; balances are as of this date.',
  })
  @IsString()
  conversionDate: string;

  @ApiProperty({ type: [OpeningBalanceLineDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningBalanceLineDto)
  lines: OpeningBalanceLineDto[];

  @ApiProperty({
    required: false,
    description:
      'Post even when other transactions are dated on or before the conversion date, or A/R / A/P differ from the imported open items.',
  })
  @IsOptional()
  @IsBoolean()
  force?: boolean;

  @ApiProperty({
    required: false,
    description: 'External-id source: qbo or qbo-<name> (default qbo-csv).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  source?: string;
}
