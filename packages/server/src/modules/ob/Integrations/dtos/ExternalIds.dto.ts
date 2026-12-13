import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ToNumber } from '@/common/decorators/Validators';
import { OB_ENTITY_TYPES, ObEntityType } from '../../Search/ObEntityTypes';
import {
  EXTERNAL_ID_MAX_LENGTH,
  SOURCE_MAX_LENGTH,
} from '../ExternalIds.service';

export class ExternalIdKeyQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(SOURCE_MAX_LENGTH)
  @ApiProperty({
    description: 'The external system, e.g. "shop".',
    example: 'shop',
  })
  source: string;

  @IsString()
  @MinLength(1)
  @MaxLength(EXTERNAL_ID_MAX_LENGTH)
  @ApiProperty({
    description: "The record's id in that system.",
    example: 'C-1001',
  })
  externalId: string;
}

export class LookupExternalIdQueryDto extends ExternalIdKeyQueryDto {
  @IsIn(OB_ENTITY_TYPES as unknown as string[])
  @ApiProperty({ enum: OB_ENTITY_TYPES })
  entityType: ObEntityType;
}

export class SetExternalIdDto extends LookupExternalIdQueryDto {
  @ToNumber()
  @IsInt()
  @Min(1)
  @ApiProperty()
  entityId: number;
}

export class ListExternalIdsQueryDto {
  @IsIn(OB_ENTITY_TYPES as unknown as string[])
  @ApiProperty({ enum: OB_ENTITY_TYPES })
  entityType: ObEntityType;

  @ToNumber()
  @IsInt()
  @Min(1)
  @ApiProperty()
  entityId: number;
}
