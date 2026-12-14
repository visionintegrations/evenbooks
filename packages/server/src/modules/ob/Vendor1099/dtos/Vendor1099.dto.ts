import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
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

/**
 * The 1099 controllers skip the global key serializer (box codes such as
 * `NEC-1` are object keys in responses), so fields are snake_case on the wire.
 */
export class EditVendorTaxProfileDto {
  @ApiProperty({ description: 'Track payments to this vendor for 1099.' })
  @IsBoolean()
  track_1099!: boolean;

  @ApiPropertyOptional({ enum: ['ein', 'ssn'], nullable: true })
  @IsOptional()
  @IsIn(['ein', 'ssn'])
  tax_id_type?: 'ein' | 'ssn' | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      '9 digits (dashes allowed). Omit to keep the stored ID, null to clear it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  tax_id?: string | null;
}

export class AccountBoxDto {
  @ApiProperty()
  @IsInt()
  account_id!: number;

  @ApiProperty({ example: 'NEC-1' })
  @IsString()
  @MaxLength(10)
  box!: string;
}

export class EditAccountBoxesDto {
  @ApiProperty({ type: [AccountBoxDto] })
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => AccountBoxDto)
  mappings!: AccountBoxDto[];
}
