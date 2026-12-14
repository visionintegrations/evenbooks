import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  CUSTOM_FIELD_DATA_TYPES,
  CUSTOM_FIELD_ENTITY_TYPES,
  MAX_DROPDOWN_OPTIONS,
} from '../customFields.utils';

export class CustomFieldTargetDto {
  @IsString()
  @IsIn(CUSTOM_FIELD_ENTITY_TYPES as unknown as string[])
  @ApiProperty({ enum: CUSTOM_FIELD_ENTITY_TYPES, example: 'SaleInvoice' })
  entityType: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ default: false })
  printOnForm?: boolean;
}

export class EditCustomFieldDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  @ApiPropertyOptional({ example: 'PO number' })
  name?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ enum: CUSTOM_FIELD_DATA_TYPES })
  dataType?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_DROPDOWN_OPTIONS)
  @IsString({ each: true })
  @ApiPropertyOptional({ type: [String] })
  options?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CustomFieldTargetDto)
  @ApiPropertyOptional({ type: [CustomFieldTargetDto] })
  targets?: CustomFieldTargetDto[];
}

export class CreateCustomFieldDto extends EditCustomFieldDto {
  @IsString()
  @MaxLength(60)
  @ApiProperty({ example: 'PO number' })
  declare name: string;

  @IsString()
  @ApiProperty({ enum: CUSTOM_FIELD_DATA_TYPES, example: 'text' })
  declare dataType: string;
}

export class CustomFieldValueDto {
  @IsInt()
  @ApiProperty({ example: 1 })
  fieldId: number;

  @IsOptional()
  @ApiPropertyOptional({
    description:
      'Text, decimal string, yyyy-mm-dd date or a dropdown choice; null or blank clears the value.',
    nullable: true,
    type: String,
  })
  value?: string | number | null;
}

export class PutCustomFieldValuesDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CustomFieldValueDto)
  @ApiProperty({ type: [CustomFieldValueDto] })
  values: CustomFieldValueDto[];
}

export class ListCustomFieldValuesQueryDto {
  @IsString()
  @ApiProperty({ enum: CUSTOM_FIELD_ENTITY_TYPES })
  entityType: string;

  @Transform(({ value }) =>
    (Array.isArray(value) ? value : String(value ?? '').split(','))
      .map((v: string) => parseInt(v, 10))
      .filter((n: number) => Number.isInteger(n)),
  )
  @IsArray()
  @ArrayMaxSize(1000)
  @ApiProperty({ description: 'Comma-separated record ids', example: '1,2,3' })
  ids: number[];
}
