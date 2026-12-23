import { ApiProperty } from '@nestjs/swagger';
import { IsValidPassword } from '@/modules/Auth/password.policy';

/** Evenbooks: the new password of an account that is claimed with an invite. */
export class ClaimInviteDto {
  @ApiProperty({
    description: 'New password for the account',
    example: 'StrongPassword123!',
  })
  @IsValidPassword()
  password: string;
}
