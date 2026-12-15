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

/** Rates entered for a revaluation: an object { EUR: "1.25" } or the query form "EUR:1.25,GBP:0.85". */
export const parseRatesInput = (value: unknown): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === 'object') return value as Record<string, unknown>;
  return Object.fromEntries(
    String(value)
      .split(',')
      .map((pair) => pair.split(':').map((p) => p.trim()))
      .filter(([ccy, rate]) => ccy && rate)
      .map(([ccy, rate]) => [ccy.toUpperCase(), rate]),
  );
};

export class CreateFxRevaluationDto {
  @ApiProperty({ example: '2026-12-31', description: 'Revaluation date D.' })
  @IsDateString()
  date: string;

  @ApiPropertyOptional({
    example: { EUR: '1.25' },
    description:
      'Rate per currency (home per foreign). A currency left out takes the stored rate on or before D.',
  })
  @IsOptional()
  rates?: Record<string, string | number>;
}

export class ListFxRevaluationsQueryDto {
  @ApiPropertyOptional({ description: 'Include voided runs (default true).' })
  @IsOptional()
  includeVoided?: string | boolean;
}

export class RealizedGainLossQueryDto {
  @ApiPropertyOptional({ example: '2026-01-01' })
  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @IsDateString()
  toDate?: string;
}

export class UnrealizedGainLossQueryDto {
  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @IsDateString()
  asOfDate?: string;

  @ApiPropertyOptional({
    example: 'EUR:1.25',
    description: 'Rates to use instead of the stored ones: EUR:1.25,GBP:0.85',
  })
  @IsOptional()
  rates?: string | Record<string, string>;
}
