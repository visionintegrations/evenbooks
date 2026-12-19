import { ApiProperty } from '@nestjs/swagger';

export class AuthMetaResponseDto {
  @ApiProperty({ description: 'Whether signup is disabled' })
  signupDisabled: boolean;

  @ApiProperty({
    description: 'Whether some emails can still sign up while it is disabled',
  })
  signupHasExceptions: boolean;

  @ApiProperty({ description: 'Whether sign-in with Google is enabled' })
  googleEnabled: boolean;

  @ApiProperty({
    description: 'The program display name set by the system admin',
    example: 'Evenbooks',
  })
  appName: string;
}
