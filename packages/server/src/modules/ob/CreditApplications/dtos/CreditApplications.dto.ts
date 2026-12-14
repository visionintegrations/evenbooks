import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNumber,
  ValidateNested,
} from 'class-validator';
import { CreatePaymentReceivedDto } from '@/modules/PaymentReceived/dtos/PaymentReceived.dto';
import { CreateBillPaymentDto } from '@/modules/BillPayments/dtos/BillPayment.dto';

export class InvoiceAmountDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  invoiceId: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiProperty()
  amount: number;
}

export class BillAmountDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  billId: number;

  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @ApiProperty()
  amount: number;
}

export class CreditMemoApplicationDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  creditNoteId: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => InvoiceAmountDto)
  @ApiProperty({ type: [InvoiceAmountDto] })
  entries: InvoiceAmountDto[];
}

export class UnappliedPaymentApplicationDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  paymentReceivedId: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => InvoiceAmountDto)
  @ApiProperty({ type: [InvoiceAmountDto] })
  entries: InvoiceAmountDto[];
}

/** Receive payment with credits (D5): credits first, then the payment, in one transaction. */
export class ReceivePaymentWithCreditsDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  customerId: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreatePaymentReceivedDto)
  @ApiPropertyOptional({
    type: CreatePaymentReceivedDto,
    nullable: true,
    description: 'Null when credits alone settle the invoices.',
  })
  payment?: CreatePaymentReceivedDto | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreditMemoApplicationDto)
  @ApiPropertyOptional({ type: [CreditMemoApplicationDto] })
  creditMemos?: CreditMemoApplicationDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UnappliedPaymentApplicationDto)
  @ApiPropertyOptional({ type: [UnappliedPaymentApplicationDto] })
  unappliedPayments?: UnappliedPaymentApplicationDto[];
}

export class VendorCreditApplicationDto {
  @ToNumber()
  @IsInt()
  @ApiProperty()
  vendorCreditId: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => BillAmountDto)
  @ApiProperty({ type: [BillAmountDto] })
  entries: BillAmountDto[];
}

/** Pay bills with vendor credits (D5): credits first, then one payment per vendor. */
export class PayBillsWithCreditsDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateBillPaymentDto)
  @ApiPropertyOptional({ type: [CreateBillPaymentDto] })
  payments?: CreateBillPaymentDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VendorCreditApplicationDto)
  @ApiPropertyOptional({ type: [VendorCreditApplicationDto] })
  vendorCredits?: VendorCreditApplicationDto[];
}
