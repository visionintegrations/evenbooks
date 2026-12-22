import { ToNumber } from '@/common/decorators/Validators';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsDateString,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { BankReconciliationTransactionKeyDto } from './BankReconciliationTransactionKey.dto';

export class UpdateBankReconciliationDto {
  @ApiPropertyOptional({
    description: 'Reconciliation period start date',
    example: '2026-11-01',
    type: String,
  })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    description: 'Reconciliation period end date',
    example: '2026-11-30',
    type: String,
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({
    description: 'Statement ending balance',
    example: 12500.75,
    type: Number,
  })
  @IsOptional()
  @ToNumber()
  @IsNumber()
  endingBalance?: number;

  @ApiPropertyOptional({
    description: 'Optional reconciliation notes',
    example: 'November statement',
    type: String,
  })
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({
    description: 'Checked/cleared transaction keys',
    type: [BankReconciliationTransactionKeyDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BankReconciliationTransactionKeyDto)
  transactions?: BankReconciliationTransactionKeyDto[];

  @ApiPropertyOptional({
    description:
      'Ledger row ids (`accountTransactionId`) of every row the screen showed, ticked or not. The request is refused with BANK_RECONCILIATION_TRANSACTIONS_CHANGED when a ticked document has a listed row that is neither ticked nor in this list, for example the reversal of a void. Without the list, only the ticked rows count as shown.',
    example: [5001, 5002],
    type: [Number],
  })
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  displayedTransactionIds?: number[];
}
