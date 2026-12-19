import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import { Request } from 'express';
import { TenantAgnosticRoute } from '@/modules/Tenancy/TenancyGlobal.guard';
import { getAuthApiKey } from '@/modules/Auth/Auth.utils';
import { AuthThrottle } from '@/modules/App/AppThrottle.throttlers';
import {
  ChangePasswordService,
  isLongLivedToken,
} from './ChangePassword.service';
import { ChangePasswordDto } from './dtos/ChangePassword.dto';

export const PASSWORD_API_KEY_NOT_ALLOWED = 'PASSWORD_API_KEY_NOT_ALLOWED';

/**
 * Evenbooks M8 P5a (E2): change your own password from a signed-in session.
 * See docs/evenbooks/design/m8-p5-users-profile.md.
 */
@Controller('ob/auth')
@ApiTags('Evenbooks security')
@TenantAgnosticRoute()
export class ObChangePasswordController {
  constructor(
    private readonly changePasswordService: ChangePasswordService,
    private readonly cls: ClsService,
  ) {}

  @Post('password')
  @HttpCode(200)
  // The strict "auth" throttler, as /auth/* (AppThrottle.throttlers.ts).
  @AuthThrottle()
  @ApiOperation({
    summary:
      'Change your own password; ends your sessions and returns a new token, or signInRequired when two-step is on',
  })
  async changePassword(@Body() body: ChangePasswordDto, @Req() req: Request) {
    if (getAuthApiKey(req.headers?.authorization || '')) {
      const message = 'Sign in to change your password; API keys cannot.';
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        message,
        errors: [{ type: PASSWORD_API_KEY_NOT_ALLOWED, message }],
      });
    }
    return this.changePasswordService.change({
      userId: Number(this.cls.get('userId')),
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
      rememberMe: isLongLivedToken((req as any).user),
    });
  }
}
