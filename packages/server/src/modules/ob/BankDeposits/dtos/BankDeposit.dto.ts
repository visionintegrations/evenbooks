import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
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

export class BankDepositItemDto {
  @IsIn(['payment_received', 'sale_receipt', 'customer_deposit'])
  @ApiProperty({
    enum: ['payment_received', 'sale_receipt', 'customer_deposit'],
  })
  type: 'payment_received' | 'sale_receipt' | 'customer_deposit';

  @ToNumber()
  @IsInt()
  @ApiProperty({
    description: 'Payment received, sales receipt or customer deposit (B1) id',
  })
  id: number;
}

export class BankDepositLineDto {
  @ToNumber()
  @IsInt()
  @ApiProperty({ description: 'Account credited (e.g. other income)' })
  accountId: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiProperty({ description: 'Amount; a negative amount debits the account' })
  amount: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Received from (contact id)' })
  receivedFromId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  @ApiPropertyOptional()
  paymentMethod?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  referenceNo?: string;
}

export class CreateBankDepositDto {
  @ToNumber()
  @IsInt()
  @IsNotEmpty()
  @ApiProperty({ description: 'Bank or cash account to deposit to' })
  depositAccountId: number;

  @IsDateString()
  @ApiProperty({ example: '2026-12-01' })
  depositDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  referenceNo?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  memo?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  branchId?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BankDepositItemDto)
  @ApiPropertyOptional({
    type: [BankDepositItemDto],
    description: 'Payments/receipts selected from Undeposited Funds',
  })
  items?: BankDepositItemDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BankDepositLineDto)
  @ApiPropertyOptional({
    type: [BankDepositLineDto],
    description: 'Add funds to this deposit',
  })
  lines?: BankDepositLineDto[];

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Cash back goes to (account id)' })
  cashBackAccountId?: number;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @ApiPropertyOptional()
  cashBackAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  cashBackMemo?: string;

  @IsOptional()
  @ApiPropertyOptional({
    description:
      'M8-FX: rate of a deposit into a foreign-currency account (home per one unit, at most 9 decimals). Omitted: the stored rate on or before the deposit date. Selected payments keep their own rate; lines and cash back use this one.',
    example: '1.100000000',
  })
  exchangeRate?: string | number;
}

export class VoidBankDepositDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  reason?: string;
}

export class GetBankDepositsQueryDto {
  @IsOptional()
  @Transform(({ value }) => parseBoolean(value, true))
  @IsBoolean()
  @ApiPropertyOptional({ default: true })
  includeVoided?: boolean;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({ default: 1 })
  page?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  @ApiPropertyOptional({ default: 50, maximum: 200 })
  pageSize?: number;
}

export class ApplyCustomerCreditEntryDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  invoiceId: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiProperty()
  amount: number;
}

export class ApplyCustomerCreditDto {
  @ToNumber()
  @IsInt()
  @ApiProperty({ description: 'Payment received holding the unapplied credit' })
  paymentReceivedId: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ApplyCustomerCreditEntryDto)
  @ApiProperty({ type: [ApplyCustomerCreditEntryDto] })
  entries: ApplyCustomerCreditEntryDto[];
}
