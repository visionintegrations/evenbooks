import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateTransferDto {
  @IsDateString()
  @ApiProperty({ example: '2026-12-10' })
  date: string;

  @ToNumber()
  @IsInt()
  @IsNotEmpty()
  @ApiProperty({
    description: 'Transfer funds from (bank, cash or credit card)',
  })
  fromAccountId: number;

  @ToNumber()
  @IsInt()
  @IsNotEmpty()
  @ApiProperty({ description: 'Transfer funds to (bank, cash or credit card)' })
  toAccountId: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 2 })
  @ApiProperty({
    description:
      'Amount, more than zero, at most two decimals. When one side is a foreign-currency account, in that currency.',
  })
  amount: number;

  @IsOptional()
  @ApiPropertyOptional({
    description:
      'M8-FX: home units per one foreign unit (decimal string or number, at most 9 decimals). Omitted: derived from home_amount, else the stored rate on or before the date.',
    example: '1.100000000',
  })
  exchangeRate?: string | number;

  @IsOptional()
  @ApiPropertyOptional({
    description:
      'M8-FX: the home-currency amount both sides move by; the rate is derived from it (9 decimals).',
    example: 1105,
  })
  homeAmount?: string | number;

  @IsOptional()
  @IsIn(['transfer', 'pay_down_credit_card'])
  @ApiPropertyOptional({
    enum: ['transfer', 'pay_down_credit_card'],
    default: 'transfer',
    description:
      'pay_down_credit_card: to must be a credit card, from a bank or cash account',
  })
  kind?: 'transfer' | 'pay_down_credit_card';

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  memo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  referenceNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  transactionNumber?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  branchId?: number;
}
