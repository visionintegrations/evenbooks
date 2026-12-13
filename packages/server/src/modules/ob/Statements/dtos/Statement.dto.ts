import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
} from 'class-validator';

const toIntArray = ({ value }: { value: unknown }) =>
  value === undefined || value === null || value === ''
    ? undefined
    : (Array.isArray(value) ? value : String(value).split(',')).map((v) =>
        Number(v),
      );

export class StatementQueryDto {
  @IsOptional()
  @IsIn(['balance_forward', 'open_item', 'transaction'])
  @ApiPropertyOptional({
    enum: ['balance_forward', 'open_item', 'transaction'],
    default: 'balance_forward',
  })
  statementType?: 'balance_forward' | 'open_item' | 'transaction';

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Defaults to today',
  })
  statementDate?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ description: 'Balance forward / transaction only' })
  startDate?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ description: 'Defaults to the statement date' })
  endDate?: string;
}

export class StatementRecipientsQueryDto extends StatementQueryDto {
  @IsOptional()
  @IsIn(['all', 'open', 'overdue'])
  @ApiPropertyOptional({ enum: ['all', 'open', 'overdue'], default: 'all' })
  customerBalanceStatus?: 'all' | 'open' | 'overdue';

  @IsOptional()
  @Transform(toIntArray)
  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  customerIds?: number[];
}

export class CreateStatementsDto extends StatementRecipientsQueryDto {}

export class ListStatementsQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  customerId?: number;
}
