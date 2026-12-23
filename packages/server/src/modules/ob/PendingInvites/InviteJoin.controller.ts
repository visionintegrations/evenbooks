import {
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import { AuthThrottle } from '@/modules/App/AppThrottle.throttlers';
import { RejectApiKeyGuard } from '@/modules/Auth/two-factor/RejectApiKey.guard';
import { TenantAgnosticRoute } from '@/modules/Tenancy/TenancyGlobal.guard';
import { UsersApplication } from '@/modules/UsersModule/Users.application';

/**
 * Evenbooks: joining another company with an account that already exists. It
 * needs both the link and a session of the invited account, and no
 * `organization-id`: the user isn't in the company yet.
 */
@Controller('invite')
@ApiTags('Users')
@TenantAgnosticRoute()
@UseGuards(RejectApiKeyGuard)
@AuthThrottle()
export class InviteJoinController {
  constructor(
    private readonly usersApplication: UsersApplication,
    private readonly cls: ClsService,
  ) {}

  @Post('join/:token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept an invitation as the signed-in user.' })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'object',
      required: ['organizationId'],
      properties: { organizationId: { type: 'string' } },
    },
  })
  joinInvite(@Param('token') token: string) {
    return this.usersApplication.joinInvite(
      token,
      this.cls.get<number>('userId'),
    );
  }
}
