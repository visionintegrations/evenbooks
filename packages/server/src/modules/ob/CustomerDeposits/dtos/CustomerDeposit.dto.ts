import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { parseBoolean } from '@/utils/parse-boolean';

export class CreateCustomerDepositDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  customerId: number;

  @IsDateString()
  @ApiProperty({ example: '2026-12-01' })
  depositDate: string;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiProperty({ description: 'Amount received' })
  amount: number;

  @ToNumber()
  @IsInt()
  @ApiProperty({
    description: 'Deposit to: bank, cash or Undeposited Funds account',
  })
  depositAccountId: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({
    description:
      'Other Current Liability account holding the deposit (default: Customer Deposits)',
  })
  liabilityAccountId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  referenceNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  @ApiPropertyOptional()
  paymentMethod?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @ApiPropertyOptional()
  memo?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  branchId?: number;
}

export class ApplyCustomerDepositEntryDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  invoiceId: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiProperty()
  amount: number;
}

export class ApplyCustomerDepositDto {
  @IsDateString()
  @ApiProperty({ example: '2026-12-05' })
  date: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ApplyCustomerDepositEntryDto)
  @ApiProperty({ type: [ApplyCustomerDepositEntryDto] })
  entries: ApplyCustomerDepositEntryDto[];
}

export class RefundCustomerDepositDto {
  @IsDateString()
  @ApiProperty({ example: '2026-12-09' })
  date: string;

  @ToNumber()
  @IsInt()
  @ApiProperty({ description: 'Refund from: a bank or cash account' })
  accountId: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiProperty()
  amount: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  referenceNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @ApiPropertyOptional()
  memo?: string;
}

export class VoidCustomerDepositDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  reason?: string;
}

export class GetCustomerDepositsQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  customerId?: number;

  @IsOptional()
  @Transform(({ value }) => parseBoolean(value, true))
  @IsBoolean()
  @ApiPropertyOptional({ default: true })
  includeVoided?: boolean;

  @IsOptional()
  @Transform(({ value }) => parseBoolean(value, false))
  @IsBoolean()
  @ApiPropertyOptional({
    default: false,
    description: 'Only deposits with an unused amount',
  })
  onlyOpen?: boolean;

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

export class GetCustomerDepositAllocationsQueryDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  invoiceId: number;
}
