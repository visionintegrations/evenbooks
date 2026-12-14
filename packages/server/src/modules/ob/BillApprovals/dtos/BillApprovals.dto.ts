import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { parseBoolean } from '@/utils/parse-boolean';

const toBool = ({ value }: { value: unknown }) =>
  value === undefined ? undefined : parseBoolean(value as any, false);
const numberToString = ({ value }: { value: unknown }) =>
  typeof value === 'number' ? String(value) : value;

export class UpdateBillApprovalSettingsDto {
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  @ApiPropertyOptional({ description: 'Hold bills for approval.' })
  enabled?: boolean;

  @IsOptional()
  @Transform(numberToString)
  @IsString()
  @MaxLength(16)
  @ApiPropertyOptional({
    description:
      'Bills of this base-currency amount or more need approval (decimal string).',
    example: '1000.00',
  })
  threshold?: string;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  @ApiPropertyOptional({
    description: 'Let the person who entered a bill approve it.',
  })
  allowSelfApproval?: boolean;
}

export class BillApprovalNoteDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @ApiPropertyOptional({ maxLength: 500 })
  note?: string;
}

export class RejectBillDto {
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  @ApiProperty({ description: 'Reason for rejecting the bill.' })
  note!: string;
}

export const BILL_APPROVAL_LIST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'bypassed',
] as const;

export class ListBillApprovalsQueryDto {
  @IsOptional()
  @IsIn(BILL_APPROVAL_LIST_STATUSES as unknown as string[])
  @ApiPropertyOptional({ enum: BILL_APPROVAL_LIST_STATUSES })
  status?: string;
}
