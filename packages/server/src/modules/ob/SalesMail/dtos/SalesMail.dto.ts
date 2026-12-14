import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsString,
  MaxLength,
} from 'class-validator';
import { IsOptional } from '@/common/decorators/Validators';
import { StatementQueryDto } from '@/modules/ob/Statements/dtos/Statement.dto';
import { SENT_DOC_TYPES, SentDocType } from '../SalesMail.rules';

export class SendStatementMailDto extends StatementQueryDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @ApiProperty({ type: [String], example: ['ar@customer.example'] })
  to!: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @ApiPropertyOptional({ type: [String] })
  cc?: string[];

  @IsString()
  @MaxLength(500)
  @ApiProperty()
  subject!: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  @ApiPropertyOptional()
  message?: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ default: true })
  attachPdf?: boolean;
}

export class SentMailsQueryDto {
  @IsIn(SENT_DOC_TYPES as unknown as string[])
  @ApiProperty({ enum: SENT_DOC_TYPES })
  docType!: SentDocType;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  @ApiPropertyOptional({ description: 'Comma-separated document ids' })
  docIds?: string;
}
