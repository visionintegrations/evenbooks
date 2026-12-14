import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, MaxLength, Min } from 'class-validator';
import { IsOptional } from '@/common/decorators/Validators';

export class AttachmentKeyQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @ApiProperty({ description: 'Attachment key, as the upload returned it' })
  key!: string;
}

export class AttachmentListQueryDto {
  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ example: 'Expense' })
  modelRef?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @ApiPropertyOptional()
  modelId?: number;
}

export class AttachmentLinkBodyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @ApiProperty()
  key!: string;

  @IsString()
  @IsNotEmpty()
  @ApiProperty({ example: 'Customer' })
  modelRef!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @ApiProperty()
  modelId!: number;
}
