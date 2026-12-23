import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PublicRoute } from '@/modules/Auth/guards/jwt.guard';
import { AuthThrottle } from '@/modules/App/AppThrottle.throttlers';
import { UsersApplication } from './Users.application';
import { InviteUserDto } from './dtos/InviteUser.dto';
import { ClaimInviteDto } from './dtos/ClaimInvite.dto';

@Controller('invite')
@ApiTags('Users')
@PublicRoute()
@AuthThrottle()
export class UsersInvitePublicController {
  constructor(private readonly usersApplication: UsersApplication) {}

  /**
   * Accept a user invitation.
   */
  @Post('accept/:token')
  @ApiOperation({ summary: 'Accept a user invitation.' })
  async acceptInvite(
    @Param('token') token: string,
    @Body() inviteUserDTO: InviteUserDto,
  ) {
    await this.usersApplication.acceptInvite(token, inviteUserDTO);

    return {
      message: 'The invitation has been accepted successfully.',
    };
  }

  /**
   * Evenbooks: join with an account that exists, after setting a new password
   * for it. Only while its email isn't proven yet (`accept_mode` is
   * `set_password`); the invitation, which was mailed to it, proves it.
   */
  @Post('claim/:token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Accept an invitation by setting a new password.',
  })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'object',
      required: ['organizationId'],
      properties: { organizationId: { type: 'string' } },
    },
  })
  claimInvite(@Param('token') token: string, @Body() body: ClaimInviteDto) {
    return this.usersApplication.claimInvite(token, body.password);
  }

  /**
   * Check if an invitation token is valid.
   */
  @Get('check/:token')
  @ApiOperation({ summary: 'Check if an invitation token is valid.' })
  async checkInvite(@Param('token') token: string) {
    const inviteDetails = await this.usersApplication.checkInvite(token);

    return inviteDetails;
  }
}
