import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsString, Max, MaxLength, Min } from 'class-validator';
import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { OB_ENTITY_TYPES } from '../ObEntityTypes';
import {
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MAX_LIMIT,
  SEARCH_MAX_QUERY_LENGTH,
} from '../ObSearch.utils';

export class ObSearchQueryDto {
  @IsString()
  @MaxLength(SEARCH_MAX_QUERY_LENGTH)
  @ApiProperty({
    description: 'Name, number, reference or amount to find.',
    example: 'INV-1001',
  })
  q: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({
    description: `Comma-separated types to search. Default: all. One or more of: ${OB_ENTITY_TYPES.join(', ')}.`,
    example: 'customer,invoice',
  })
  types?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(SEARCH_MAX_LIMIT)
  @ApiPropertyOptional({
    default: SEARCH_DEFAULT_LIMIT,
    maximum: SEARCH_MAX_LIMIT,
  })
  limit?: number;
}
