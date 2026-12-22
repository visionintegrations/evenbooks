import { ToNumber } from '@/common/decorators/Validators';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { BankReconciliationTransactionKeyDto } from './BankReconciliationTransactionKey.dto';

export class FinishBankReconciliationDto {
  @ApiPropertyOptional({
    description: 'Final statement ending balance',
    example: 12500.75,
    type: Number,
  })
  @IsOptional()
  @ToNumber()
  @IsNumber()
  endingBalance?: number;

  @ApiPropertyOptional({
    description: 'Final checked/cleared transaction keys',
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

  @ApiPropertyOptional({
    description: 'Optional reconciliation notes',
    type: String,
  })
  @IsOptional()
  @IsString()
  notes?: string;
}
