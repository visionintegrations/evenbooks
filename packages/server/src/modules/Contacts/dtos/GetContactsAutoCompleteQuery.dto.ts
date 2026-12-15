import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/** Evenbooks: the most contacts one auto-complete request returns. */
export const CONTACTS_AUTO_COMPLETE_MAX_LIMIT = 50;

export class GetContactsAutoCompleteQuery {
  @ApiPropertyOptional({
    description: 'Maximum number of contacts to return (at most 50).',
    example: 10,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CONTACTS_AUTO_COMPLETE_MAX_LIMIT)
  @IsOptional()
  limit: number;

  @ApiPropertyOptional({
    description: 'Keyword to filter contacts by display name.',
    example: 'Acme',
  })
  @IsString()
  @IsOptional()
  keyword: string;
}
