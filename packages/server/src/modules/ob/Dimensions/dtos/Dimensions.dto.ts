import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ToNumber } from '@/common/decorators/Validators';
import { parseBoolean } from '@/utils/parse-boolean';
import { CLASS_ASSIGNMENTS, LOCATION_LABELS } from '../Dimensions.constants';

const toIdArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const list = Array.isArray(value) ? value : String(value).split(',');
  return list.map((v) => Number(v));
};

export class EditDimensionSettingsDto {
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => parseBoolean(value, false))
  @ApiPropertyOptional({ description: 'Track classes' })
  trackClasses?: boolean;

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => parseBoolean(value, false))
  @ApiPropertyOptional({ description: 'Track locations' })
  trackLocations?: boolean;

  @IsOptional()
  @IsIn(CLASS_ASSIGNMENTS)
  @ApiPropertyOptional({ enum: CLASS_ASSIGNMENTS })
  classAssignment?: (typeof CLASS_ASSIGNMENTS)[number];

  @IsOptional()
  @IsIn(LOCATION_LABELS)
  @ApiPropertyOptional({ enum: LOCATION_LABELS })
  locationLabel?: string;
}

export class CreateDimensionOptionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @ApiProperty({ example: 'Events' })
  name: string;
}

export class EditDimensionOptionDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @ApiPropertyOptional()
  name?: string;

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => parseBoolean(value, true))
  @ApiPropertyOptional()
  active?: boolean;
}

export class DimensionOptionsQueryDto {
  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => parseBoolean(value, false))
  @ApiPropertyOptional({ description: 'Include inactive options' })
  includeInactive?: boolean;
}

export class ProfitLossByDimensionQueryDto {
  @IsOptional()
  @IsIn(['class', 'location'])
  @ApiPropertyOptional({ enum: ['class', 'location'] })
  dimension?: 'class' | 'location';

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional({ description: 'Any tracking category id' })
  categoryId?: number;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  toDate?: string;

  @IsOptional()
  @IsIn(['accrual', 'cash'])
  @ApiPropertyOptional({ enum: ['accrual', 'cash'] })
  basis?: string;

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  classIds?: number[];

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  locationIds?: number[];

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  trackingOptionIds?: number[];

  @IsOptional()
  @Transform(toIdArray)
  @IsArray()
  @IsInt({ each: true })
  @ApiPropertyOptional({ type: [Number] })
  trackingUnassignedCategoryIds?: number[];
}
