import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class VoidDocumentDto {
  @ApiPropertyOptional({ description: 'Why the transaction is voided.' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}
