import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsString,
  MaxLength,
} from 'class-validator';
import { parseBoolean } from '@/utils/parse-boolean';
import { CreateCreditNoteDto } from '@/modules/CreditNotes/dtos/CreditNote.dto';

/** Payment methods a sales document can record (P4 D7). Informational: they post nothing. */
export const PAYMENT_METHODS = [
  'cash',
  'check',
  'credit_card',
  'debit_card',
  'bank_transfer',
  'other',
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Document types that can carry payment details. */
export const PAYMENT_DETAIL_TYPES = ['sale_receipt', 'refund_receipt'] as const;
export type PaymentDetailType = (typeof PAYMENT_DETAIL_TYPES)[number];

export class PaymentDetailsDto {
  @IsOptional()
  @IsIn(PAYMENT_METHODS as unknown as string[])
  @ApiPropertyOptional({ enum: PAYMENT_METHODS })
  paymentMethod?: PaymentMethod | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  @ApiPropertyOptional({ maxLength: 20 })
  checkNumber?: string | null;
}

/**
 * Creates a refund receipt: the credit-note fields (lines, tax, discount, Class/Location) plus
 * the account the money comes out of. The credit note is always created open (D8).
 */
export class CreateRefundReceiptDto extends CreateCreditNoteDto {
  @ToNumber()
  @IsInt()
  @ApiProperty({
    description: 'Refund from: a bank, cash or credit card account',
  })
  refundAccountId: number;

  @IsOptional()
  @IsIn(PAYMENT_METHODS as unknown as string[])
  @ApiPropertyOptional({ enum: PAYMENT_METHODS })
  paymentMethod?: PaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  @ApiPropertyOptional({ maxLength: 20 })
  checkNumber?: string;
}

/** The only fields a saved refund receipt can change (D3): text, never money. */
export class EditRefundReceiptDto extends PaymentDetailsDto {
  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ description: 'Message on the refund receipt' })
  note?: string | null;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ description: 'Memo / note for statements' })
  termsConditions?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional({ description: "The refund's reference no." })
  referenceNo?: string | null;
}

export const EDITABLE_REFUND_RECEIPT_FIELDS = [
  'note',
  'termsConditions',
  'referenceNo',
  'paymentMethod',
  'checkNumber',
];

export class VoidRefundReceiptDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @ApiPropertyOptional()
  reason?: string;
}

export class RefundReceiptsQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  customerId?: number;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  toDate?: string;

  @IsOptional()
  @Transform(({ value }) => parseBoolean(value, false))
  @IsBoolean()
  @ApiPropertyOptional({ default: false })
  includeVoided?: boolean;
}
