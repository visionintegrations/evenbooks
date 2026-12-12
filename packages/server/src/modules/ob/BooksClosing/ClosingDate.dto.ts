import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MinLength,
} from 'class-validator';

export class SetClosingDateDto {
  @ApiProperty({
    example: '2026-03-31',
    description: 'Closing date (YYYY-MM-DD).',
  })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  closingDate: string;

  @ApiProperty({
    enum: ['warn', 'password'],
    description:
      'warn: allow changes after a warning; password: allow changes after entering the closing date password.',
  })
  @IsIn(['warn', 'password'])
  mode: 'warn' | 'password';

  @ApiPropertyOptional({
    description:
      'New closing date password (min 6). Keeps the stored one when omitted.',
  })
  @IsOptional()
  @IsString()
  @MinLength(6)
  password?: string;
}
