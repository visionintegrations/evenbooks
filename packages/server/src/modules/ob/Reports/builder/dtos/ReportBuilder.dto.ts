import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { SOURCES, Source } from '../spec';

export class ReportBuilderFieldsQueryDto {
  @IsOptional()
  @IsIn(SOURCES as unknown as string[])
  @ApiPropertyOptional({ enum: SOURCES, default: 'transactions' })
  source?: Source;
}

export class ReportBuilderSpecDto {
  /** The builder spec (validated by the service against the field catalogue). */
  @IsObject()
  @ApiProperty({ type: Object })
  spec: Record<string, unknown>;
}

export class ReportGroupDto {
  @IsString()
  @MaxLength(100)
  @ApiProperty({ example: 'Month-end' })
  name: string;
}
