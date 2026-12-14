import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { parseBoolean } from '@/utils/parse-boolean';

const numberToString = ({ value }: { value: unknown }) =>
  typeof value === 'number' ? String(value) : value;

const toBool = ({ value }: { value: unknown }) =>
  value === undefined ? undefined : parseBoolean(value as any, false);

export class UpdatePaymentsSettingsDto {
  @IsOptional()
  @IsString()
  @MaxLength(20)
  @ApiPropertyOptional({ description: 'Provider id used for new checkouts.' })
  provider?: string | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({
    description:
      'Deposit account (default Undeposited Funds); null resets to the default.',
  })
  depositAccountId?: number | null;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({
    description:
      'M7d: expense account for processing fees; null resets to "Payment processing fees".',
  })
  feeAccountId?: number | null;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  @ApiPropertyOptional()
  defaultCard?: boolean;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  @ApiPropertyOptional()
  defaultBank?: boolean;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  @ApiPropertyOptional()
  allowPartial?: boolean;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(3650)
  @ApiPropertyOptional({ description: 'Default invoice share-link lifetime.' })
  linkDays?: number;
}

export class InvoicePaymentOptionsDto {
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  @ApiPropertyOptional()
  card?: boolean;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  @ApiPropertyOptional()
  bank?: boolean;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  @ApiPropertyOptional()
  allowPartial?: boolean;
}

export class CreateInvoiceShareLinkDto {
  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ description: 'Last day the link works (YYYY-MM-DD).' })
  expiryDate?: string;
}

export class ResolveIntentDto {
  @IsString()
  @MaxLength(500)
  @ApiProperty({ description: 'Why the review flag is cleared.' })
  note: string;
}

export class RefundIntentDto {
  @IsOptional()
  @Transform(numberToString)
  @IsString()
  @ApiPropertyOptional({
    description:
      'M7d: amount to refund as a decimal string, e.g. "50.00". Defaults to the refundable balance.',
    example: '50.00',
  })
  amount?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @ApiPropertyOptional({
    description: 'M7d: why the money goes back (kept on the refund).',
  })
  reason?: string;

  @IsOptional()
  @IsIn(['succeed', 'fail', 'hold'])
  @ApiPropertyOptional({
    description:
      'Test provider only (ignored otherwise): finish the simulated refund now (succeed, default), fail it, or hold it pending.',
    enum: ['succeed', 'fail', 'hold'],
  })
  testOutcome?: 'succeed' | 'fail' | 'hold';
}

export class PublicPayInvoiceDto {
  @Transform(numberToString)
  @IsString()
  @Matches(/^\d{1,10}(\.\d{1,3})?$/, { message: 'PORTAL_AMOUNT_INVALID' })
  @ApiProperty({
    description: 'Amount as a decimal string, e.g. "200.00".',
    example: '200.00',
  })
  amount: string;

  @IsIn(['card', 'bank'])
  @ApiProperty({ enum: ['card', 'bank'] })
  method: 'card' | 'bank';

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  payerName?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  @ApiPropertyOptional()
  payerEmail?: string;
}

export class TestCheckoutApproveDto {
  @IsOptional()
  @Transform(numberToString)
  @IsString()
  @Matches(/^\d{1,10}(\.\d{1,3})?$/)
  @ApiPropertyOptional({
    description:
      'Approve a different amount than the checkout (simulates a partial capture).',
  })
  amount?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/)
  @ApiPropertyOptional({
    description:
      'Settle in a different currency than the checkout (simulates a currency mismatch).',
  })
  currency?: string;

  @IsOptional()
  @Transform(numberToString)
  @IsString()
  @Matches(/^\d{1,10}(\.\d{1,3})?$/)
  @ApiPropertyOptional({
    description:
      'M7d: processing fee the simulated provider charges, e.g. "3.20".',
  })
  fee?: string;
}

export class TestProviderRefundDto {
  @Transform(numberToString)
  @IsString()
  @Matches(/^\d{1,10}(\.\d{1,3})?$/)
  @ApiProperty({
    description: 'Amount the simulated provider refunds, e.g. "30.00".',
  })
  amount: string;

  @IsOptional()
  @IsIn(['succeed', 'fail'])
  @ApiPropertyOptional({ enum: ['succeed', 'fail'] })
  outcome?: 'succeed' | 'fail';
}

export class VoidPaymentFeeDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @ApiPropertyOptional()
  reason?: string;
}
