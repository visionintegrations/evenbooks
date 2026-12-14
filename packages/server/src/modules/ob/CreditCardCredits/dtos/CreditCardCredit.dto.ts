import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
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

export class CreditCardCreditLineDto {
  @ToNumber()
  @IsInt()
  @ApiProperty({ description: 'Category account credited (e.g. an expense)' })
  accountId: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 2 })
  @ApiProperty({ description: 'Amount; a negative amount debits the account' })
  amount: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  description?: string;
}

export class CreateCreditCardCreditDto {
  @ToNumber()
  @IsInt()
  @IsNotEmpty()
  @ApiProperty({ description: 'Credit card account the credit goes onto' })
  cardAccountId: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Payee (vendor id)' })
  payeeId?: number;

  @IsDateString()
  @ApiProperty({ example: '2026-12-10' })
  creditDate: string;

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

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreditCardCreditLineDto)
  @ApiProperty({ type: [CreditCardCreditLineDto] })
  lines: CreditCardCreditLineDto[];
}

export class VoidCreditCardCreditDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  reason?: string;
}

export class GetCreditCardCreditsQueryDto {
  @IsOptional()
  @Transform(({ value }) => parseBoolean(value, true))
  @IsBoolean()
  @ApiPropertyOptional({ default: true })
  includeVoided?: boolean;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Only credits on this card account' })
  cardAccountId?: number;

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
