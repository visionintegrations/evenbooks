import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class AssignAccountDetailTypeDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @ApiProperty({
    description:
      'Detail type key from GET /ob/account-detail-types; null resets the account to its default.',
    example: 'savings',
    nullable: true,
  })
  detailType: string | null;
}
