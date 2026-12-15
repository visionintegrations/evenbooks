import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
} from 'class-validator';

export class CreateExchangeRateDto {
  @ApiProperty({ example: 'EUR' })
  @IsString()
  @Length(3, 3)
  currencyCode: string;

  @ApiProperty({ example: '2026-01-10' })
  @IsDateString()
  date: string;

  @ApiProperty({
    example: '1.10',
    description: 'Home units per one foreign unit, > 0, at most 9 decimals.',
  })
  @IsNotEmpty()
  rate: string | number;

  @ApiPropertyOptional({ enum: ['manual', 'feed'] })
  @IsOptional()
  @IsIn(['manual', 'feed'])
  source?: 'manual' | 'feed';
}

export class EditExchangeRateDto {
  @ApiPropertyOptional({ example: '2026-01-10' })
  @IsOptional()
  @IsDateString()
  date?: string;

  @ApiPropertyOptional({ example: '1.10' })
  @IsOptional()
  @IsNotEmpty()
  rate?: string | number;
}

export class ListExchangeRatesQueryDto {
  @ApiPropertyOptional({ example: 'EUR' })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currencyCode?: string;
}
