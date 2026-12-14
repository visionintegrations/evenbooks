import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsOptional, ToNumber } from '@/common/decorators/Validators';

export class AdminTwoFactorResetDto {
  @ApiProperty({ description: 'The password of the signed-in administrator.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password: string;

  @ApiPropertyOptional({
    description:
      'A code from the administrator authenticator app, when the administrator uses two-step.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  code?: string;

  @ApiPropertyOptional({
    description: 'One of the administrator recovery codes, instead of a code.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  recoveryCode?: string;
}

export class AuthEventsQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  userId?: number;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ description: 'ISO date or date-time, inclusive.' })
  from?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ description: 'ISO date or date-time, exclusive.' })
  to?: string;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({ default: 1 })
  page?: number;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(100)
  @ApiPropertyOptional({ default: 50, maximum: 100 })
  pageSize?: number;
}
