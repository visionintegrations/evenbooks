import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { IsValidPassword } from '@/modules/Auth/password.policy';

export class ChangePasswordDto {
  @ApiProperty({ description: 'The current password of the signed-in user.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  currentPassword: string;

  @ApiProperty({ description: 'The new password (10 to 128 characters).' })
  @IsValidPassword()
  newPassword: string;
}
